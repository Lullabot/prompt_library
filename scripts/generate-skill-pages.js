#!/usr/bin/env node
/**
 * Generate prompt-library skill pages from the lullabot-skills submodule.
 *
 * For each `<name>/` folder in `_skills-vendor/`, reads SKILL.md + meta.yml,
 * then writes `<discipline>/skills/<name>.md` (with prompt-library frontmatter
 * wrapping the SKILL.md body in five backticks) plus copies the skill's
 * resource files to `<discipline>/skills/<name>/`.
 *
 * meta.yml is read from the skill folder first. Skills whose upstream repo
 * doesn't carry one (e.g. a vanilla third-party skill repo) can instead keep
 * it in this repo as a sidecar at `_skills-meta/<name>/meta.yml`.
 *
 * Generated files are gitignored. The build runs this in `prebuild`, and
 * `npm start` runs it once at startup.
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const yaml = require('js-yaml');
const matter = require('gray-matter');

const ROOT = path.resolve(__dirname, '..');
const VENDOR_DIR = path.join(ROOT, '_skills-vendor');
const META_DIR = path.join(ROOT, '_skills-meta');

// GitHub owners a sidecar-backed skill may be sourced from. A sidecar lets a
// skill skip the lullabot-skills review flow entirely, so we only accept one
// whose upstream repo we control.
const SIDECAR_ALLOWED_OWNERS = ['Lullabot'];

const VALID_DISCIPLINES = new Set([
  'admin',
  'development',
  'content-strategy',
  'design',
  'project-management',
  'quality-assurance',
  'sales-marketing',
]);

class GenerateSkillsError extends Error {}

function fail(msg) {
  throw new GenerateSkillsError(msg);
}

function isSkillDir(entry) {
  if (!entry.isDirectory()) return false;
  if (entry.name.startsWith('.')) return false;
  const skillMd = path.join(VENDOR_DIR, entry.name, 'SKILL.md');
  return fs.existsSync(skillMd);
}

// Walk git history of a skill folder and collect:
//   - lastUpdated: commit date (YYYY-MM-DD) of the most recent commit that
//     touched any file in <skillDir>/
//   - changelog:   array of { date, summary } entries, one per
//     `User-Facing-Change:` (or `User-Facing-Change[<name>]:`) trailer line
//     in commit messages of commits that touched this skill folder.
//     Newest first.
//
// Unscoped trailers apply to this skill. Scoped trailers apply only when
// the bracketed name matches `skillName`. This lets multi-skill commits
// emit one trailer per skill.
//
// If the directory isn't a git repo, or git isn't available, returns
// `{ lastUpdated: null, changelog: [] }` so the rest of the build can
// continue. meta.yml values always win over git-derived values.
function gitMetaForSkill(skillName, vendorDir) {
  // Cheap: just the last commit's date.
  let lastUpdated = null;
  try {
    const out = execFileSync(
      'git',
      ['-C', vendorDir, 'log', '-1', '--format=%cs', '--', `${skillName}/`],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
    ).trim();
    if (out) lastUpdated = out;
  } catch {
    return { lastUpdated: null, changelog: [] };
  }

  if (!lastUpdated) {
    return { lastUpdated: null, changelog: [] };
  }

  // Targeted: only commits whose message contains the trailer marker.
  // --grep filters server-side so we don't buffer commit bodies for noisy histories.
  const FIELD_SEP = '\x1f';
  const RECORD_SEP = '\x1e';
  let raw = '';
  try {
    raw = execFileSync(
      'git',
      [
        '-C', vendorDir,
        'log',
        '--grep=^User-Facing-Change',
        '--extended-regexp',
        `--pretty=format:%cs${FIELD_SEP}%B${RECORD_SEP}`,
        '--',
        `${skillName}/`,
      ],
      { encoding: 'utf8', maxBuffer: 10 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] }
    );
  } catch {
    // History too shallow or git unavailable for the second query — return
    // what we have. lastUpdated alone is still useful.
    return { lastUpdated, changelog: [] };
  }

  if (!raw) return { lastUpdated, changelog: [] };

  const scopedRe = /^User-Facing-Change\[([^\]]+)\]:\s*(.+)$/;
  const bareRe = /^User-Facing-Change:\s*(.+)$/;
  const changelog = [];
  // git log default order is newest-first; iterate in that order and append.
  for (const record of raw.split(RECORD_SEP).map(s => s.replace(/^\n+/, '')).filter(Boolean)) {
    const [date, body] = record.split(FIELD_SEP);
    if (!date || !body) continue;
    for (const line of body.split('\n')) {
      const scoped = line.match(scopedRe);
      if (scoped) {
        if (scoped[1].trim() === skillName) {
          changelog.push({ date, summary: scoped[2].trim() });
        }
        continue;
      }
      const bare = line.match(bareRe);
      if (bare) {
        changelog.push({ date, summary: bare[1].trim() });
      }
    }
  }

  return { lastUpdated, changelog };
}

// Turn a git remote URL into a GitHub `owner/repo` slug. Accepts the https,
// ssh and scp-style forms git writes for GitHub remotes. Returns null for
// anything that isn't github.com so we never echo an arbitrary (possibly
// credential-bearing) remote URL onto a public page.
function parseGitHubRemote(remoteUrl) {
  if (!remoteUrl) return null;
  const m = remoteUrl
    .trim()
    .match(/^(?:https?:\/\/(?:[^@/]+@)?github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/);
  if (!m) return null;
  return { owner: m[1], repo: m[2] };
}

// Read where a skill's files come from: the GitHub repo its folder belongs
// to (the folder's own submodule, or the enclosing lullabot-skills checkout)
// and the commit that is pinned there. Returns
//   { repo: 'owner/name', commit, shortCommit, url }
// where `url` points at the skill folder on GitHub at that exact commit, or
// null when the folder isn't in a git checkout or its origin isn't GitHub.
function gitSourceForSkill(skillName, vendorDir) {
  const skillDir = path.join(vendorDir, skillName);
  const git = (args) =>
    execFileSync('git', ['-C', skillDir, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();

  let remote;
  let commit;
  let prefix;
  try {
    remote = git(['remote', 'get-url', 'origin']);
    commit = git(['rev-parse', 'HEAD']);
    // Path of the skill folder inside its repo: "" for a skill that is its
    // own submodule, "<name>/" for a folder inside lullabot-skills.
    prefix = git(['rev-parse', '--show-prefix']);
  } catch {
    return null;
  }

  const gh = parseGitHubRemote(remote);
  if (!gh || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commit)) return null;

  const repo = `${gh.owner}/${gh.repo}`;
  const subPath = prefix.replace(/\/$/, '');
  return {
    repo,
    commit,
    shortCommit: commit.slice(0, 7),
    url: `https://github.com/${repo}/tree/${commit}${subPath ? `/${subPath}` : ''}`,
  };
}

function readSkill(skillName, vendorDir = VENDOR_DIR, metaDir = META_DIR) {
  const skillDir = path.join(vendorDir, skillName);
  const skillMdPath = path.join(skillDir, 'SKILL.md');
  const rel = path.relative(path.dirname(vendorDir), skillDir);

  if (!fs.existsSync(skillMdPath)) {
    fail(`Missing SKILL.md in ${rel}/`);
  }

  // meta.yml inside the skill folder is authoritative; the sidecar is only a
  // fallback for upstream repos that don't ship one.
  const bundledMetaPath = path.join(skillDir, 'meta.yml');
  const sidecarMetaPath = path.join(metaDir, skillName, 'meta.yml');
  let metaPath;
  let metaFrom;
  if (fs.existsSync(bundledMetaPath)) {
    metaPath = bundledMetaPath;
    metaFrom = 'bundled';
  } else if (fs.existsSync(sidecarMetaPath)) {
    metaPath = sidecarMetaPath;
    metaFrom = 'sidecar';
  } else {
    const sidecarRel = path.relative(path.dirname(vendorDir), sidecarMetaPath);
    fail(
      `Missing meta.yml for skill "${skillName}" — expected ${rel}/meta.yml ` +
      `or a sidecar at ${sidecarRel}`
    );
  }
  const metaRel = path.relative(path.dirname(vendorDir), metaPath);

  const skillRaw = fs.readFileSync(skillMdPath, 'utf8');
  let skillFm;
  try {
    skillFm = matter(skillRaw);
  } catch (err) {
    fail(
      `Invalid YAML frontmatter in ${rel}/SKILL.md — ${err.reason || err.message}. ` +
      `Multi-line description values must be quoted or use YAML folded scalar (>-).`
    );
  }

  let meta;
  try {
    meta = yaml.load(fs.readFileSync(metaPath, 'utf8')) || {};
  } catch (err) {
    fail(`Invalid YAML in ${metaRel} — ${err.reason || err.message}.`);
  }

  // A skill may declare one discipline or a list of them. The skill bundle is
  // shared across consumers, so it's free to use categories this site doesn't
  // model (e.g. "security", "admin"). We file the skill under the first
  // declared value we recognize and ignore the rest. We only fail if NONE of
  // the declared disciplines is one this site supports.
  const declared = (Array.isArray(meta.discipline) ? meta.discipline : [meta.discipline])
    .filter((d) => typeof d === 'string' && d.trim())
    .map((d) => d.trim());
  const resolved = declared.find((d) => VALID_DISCIPLINES.has(d));
  if (!resolved) {
    const got = declared.length ? declared.map((d) => `"${d}"`).join(', ') : '(none)';
    fail(
      `No supported discipline in ${metaRel} — declared ${got}. ` +
      `At least one must be: ${[...VALID_DISCIPLINES].join(', ')}`
    );
  }
  // Collapse to the single resolved value for everything downstream
  // (frontmatter, output path, cleanup) which assumes a scalar discipline.
  meta.discipline = resolved;
  if (!meta.title) fail(`Missing title in ${metaRel}`);
  if (!meta.date) fail(`Missing date in ${metaRel}`);
  if (!skillFm.data.name) fail(`Missing 'name' in ${rel}/SKILL.md frontmatter (Claude Code requires it).`);
  if (!skillFm.data.description) fail(`Missing 'description' in ${rel}/SKILL.md frontmatter (Claude Code requires it).`);

  // Derive lastUpdated + changelog from git history. meta.yml values win.
  const gitMeta = gitMetaForSkill(skillName, vendorDir);
  if (!meta.lastUpdated && gitMeta.lastUpdated) {
    meta.lastUpdated = gitMeta.lastUpdated;
  }
  if (!meta.changelog && gitMeta.changelog.length > 0) {
    meta.changelog = gitMeta.changelog;
  }

  // Where the skill's files come from, for the "Source" line on its page.
  const source = gitSourceForSkill(skillName, vendorDir);

  if (metaFrom === 'sidecar') {
    const allowed = SIDECAR_ALLOWED_OWNERS.map((o) => o.toLowerCase());
    if (!source) {
      fail(
        `Cannot determine the upstream GitHub repo for sidecar-backed skill ${rel}/ ` +
        `(${metaRel}). Sidecar meta.yml is only accepted for skills checked out ` +
        `from a GitHub repo owned by: ${SIDECAR_ALLOWED_OWNERS.join(', ')}.`
      );
    }
    if (!allowed.includes(source.repo.split('/')[0].toLowerCase())) {
      fail(
        `Sidecar-backed skill ${rel}/ comes from ${source.repo}, but sidecar ` +
        `meta.yml (${metaRel}) is only accepted for repos owned by: ` +
        `${SIDECAR_ALLOWED_OWNERS.join(', ')}.`
      );
    }
  }

  return {
    name: skillName,
    skillDir,
    // Preserve upstream content verbatim — don't trim trailing whitespace
    // that might be meaningful (e.g., hard line breaks in markdown).
    skillBody: skillRaw,
    description: skillFm.data.description || '',
    meta,
    metaFrom,
    source,
  };
}

function buildFrontmatter({ skill }) {
  const fm = {
    title: skill.meta.title,
    description: skill.description,
    date: skill.meta.date,
    layout: 'markdown.njk',
    discipline: skill.meta.discipline,
    contentType: 'skills',
  };
  if (skill.meta.version) fm.version = skill.meta.version;
  if (skill.meta.lastUpdated) fm.lastUpdated = skill.meta.lastUpdated;
  if (skill.meta.changelog) fm.changelog = skill.meta.changelog;
  if (skill.meta.tags) fm.tags = skill.meta.tags;
  if (skill.source) {
    fm.skillSource = {
      repo: skill.source.repo,
      commit: skill.source.shortCommit,
      url: skill.source.url,
    };
  }

  // gray-matter's stringify produces clean YAML
  return matter.stringify('', fm).replace(/\n$/, '');
}

function buildPageContent(skill) {
  const frontmatter = buildFrontmatter({ skill });
  return `${frontmatter}\n\n\`\`\`\`\`\n${skill.skillBody}\n\`\`\`\`\`\n`;
}

function copyResources(skill, destDir) {
  // Copy everything in the skill's vendor dir except SKILL.md and meta.yml
  const entries = fs.readdirSync(skill.skillDir, { withFileTypes: true });
  let hasResources = false;
  for (const entry of entries) {
    if (entry.name === 'SKILL.md' || entry.name === 'meta.yml') continue;
    if (entry.name.startsWith('.')) continue;
    const src = path.join(skill.skillDir, entry.name);
    const dest = path.join(destDir, entry.name);
    fs.cpSync(src, dest, { recursive: true });
    hasResources = true;
  }
  return hasResources;
}

function cleanGeneratedSkills() {
  // Remove every <discipline>/skills/<name>.md and <discipline>/skills/<name>/
  // except index.njk. Generated files are listed in .gitignore so this is safe.
  for (const discipline of VALID_DISCIPLINES) {
    const dir = path.join(ROOT, discipline, 'skills');
    if (!fs.existsSync(dir)) continue;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'index.njk') continue;
      if (entry.name.startsWith('.')) continue;
      fs.rmSync(path.join(dir, entry.name), { recursive: true, force: true });
    }
  }
}

function main() {
  if (!fs.existsSync(VENDOR_DIR)) {
    fail(
      `_skills-vendor/ not found. Run \`git submodule update --init --recursive\` ` +
      `to initialize the lullabot-skills submodule.`
    );
  }

  const entries = fs.readdirSync(VENDOR_DIR, { withFileTypes: true });
  const skillEntries = entries.filter(isSkillDir);

  if (skillEntries.length === 0) {
    fail(`No skills found in _skills-vendor/. Is the submodule initialized?`);
  }

  cleanGeneratedSkills();

  const generated = [];
  for (const entry of skillEntries) {
    const skill = readSkill(entry.name);
    const targetMdPath = path.join(
      ROOT,
      skill.meta.discipline,
      'skills',
      `${skill.name}.md`
    );
    const targetResourceDir = path.join(
      ROOT,
      skill.meta.discipline,
      'skills',
      skill.name
    );

    fs.mkdirSync(path.dirname(targetMdPath), { recursive: true });
    fs.writeFileSync(targetMdPath, buildPageContent(skill));

    fs.mkdirSync(targetResourceDir, { recursive: true });
    const hasResources = copyResources(skill, targetResourceDir);
    if (!hasResources) {
      // Empty resource dir would still be passthrough-copied; remove it
      fs.rmSync(targetResourceDir, { recursive: true, force: true });
    }

    generated.push(`${skill.meta.discipline}/skills/${skill.name}`);
  }

  console.log(
    `[generate-skill-pages] Generated ${generated.length} skill page(s):`
  );
  for (const p of generated.sort()) console.log(`  - ${p}`);
}

if (require.main === module) {
  try {
    main();
  } catch (err) {
    if (err instanceof GenerateSkillsError) {
      console.error(`[generate-skill-pages] ${err.message}`);
      process.exit(1);
    }
    throw err;
  }
}

module.exports = {
  readSkill,
  buildPageContent,
  gitMetaForSkill,
  gitSourceForSkill,
  parseGitHubRemote,
  VALID_DISCIPLINES,
  SIDECAR_ALLOWED_OWNERS,
  GenerateSkillsError,
};
