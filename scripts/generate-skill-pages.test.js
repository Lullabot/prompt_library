const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');

const { execFileSync } = require('child_process');

const {
  readSkill,
  buildPageContent,
  gitMetaForSkill,
  gitSourceForSkill,
  parseGitHubRemote,
  VALID_DISCIPLINES,
  GenerateSkillsError,
} = require('./generate-skill-pages');

// These tests rely on the lullabot-skills submodule being initialized.
// They exercise the real fixtures rather than synthesizing fake ones,
// which keeps them honest about real upstream content.

const VENDOR_DIR = path.resolve(__dirname, '..', '_skills-vendor');

function vendorAvailable() {
  return fs.existsSync(path.join(VENDOR_DIR, 'cloudflare-tunnel', 'SKILL.md'));
}

test('VALID_DISCIPLINES contains the seven disciplines', () => {
  assert.equal(VALID_DISCIPLINES.size, 7);
  assert.ok(VALID_DISCIPLINES.has('admin'));
  assert.ok(VALID_DISCIPLINES.has('development'));
  assert.ok(VALID_DISCIPLINES.has('content-strategy'));
  assert.ok(VALID_DISCIPLINES.has('design'));
  assert.ok(VALID_DISCIPLINES.has('project-management'));
  assert.ok(VALID_DISCIPLINES.has('quality-assurance'));
  assert.ok(VALID_DISCIPLINES.has('sales-marketing'));
});

test('readSkill loads SKILL.md + meta.yml correctly', { skip: !vendorAvailable() }, () => {
  const skill = readSkill('cloudflare-tunnel');
  assert.equal(skill.name, 'cloudflare-tunnel');
  assert.equal(skill.meta.discipline, 'development');
  assert.equal(skill.meta.title, 'Cloudflare Tunnel');
  assert.ok(skill.description.length > 0, 'description should come from SKILL.md frontmatter');
  assert.ok(skill.skillBody.includes('# Cloudflare Tunnel'), 'body should contain H1');
  assert.ok(Array.isArray(skill.meta.tags));
});

test('buildPageContent wraps SKILL.md body in five backticks', { skip: !vendorAvailable() }, () => {
  const skill = readSkill('cloudflare-tunnel');
  const page = buildPageContent(skill);

  // Must have outer prompt-library frontmatter
  assert.match(page, /^---\n[\s\S]*?\n---\n/, 'has outer frontmatter');
  assert.match(page, /discipline: development/);
  assert.match(page, /contentType: skills/);
  assert.match(page, /layout: markdown\.njk/);

  // Must wrap body in five backticks
  const fenceMatches = page.match(/^`{5}$/gm);
  assert.ok(fenceMatches && fenceMatches.length === 2, 'has opening + closing five-backtick fences');

  // Body must contain the SKILL.md frontmatter intact (Claude Code reads it)
  assert.match(page, /name: cloudflare-tunnel/);
});

test('buildPageContent preserves optional version fields when present', { skip: !vendorAvailable() }, () => {
  const skill = readSkill('gws-cli');
  const page = buildPageContent(skill);
  assert.match(page, /version: 1\.1\.0/);
  assert.match(page, /lastUpdated:/);
  assert.match(page, /changelog:/);
});

test('buildPageContent omits version fields when absent (and no git history)', () => {
  // Use a non-git fixture so neither meta.yml nor git provide values.
  const { vendorDir, cleanup } = makeFixture({
    'SKILL.md': '---\nname: x\ndescription: y\n---\n# x\n',
    'meta.yml': 'title: X\ndiscipline: development\ndate: "2025-01-01"\n',
  });
  try {
    const skill = readSkill('bad-skill', vendorDir);
    const page = buildPageContent(skill);
    assert.doesNotMatch(page, /^version:/m);
    assert.doesNotMatch(page, /^lastUpdated:/m);
    assert.doesNotMatch(page, /^changelog:/m);
  } finally {
    cleanup();
  }
});

function makeFixture(files) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-test-'));
  const skillDir = path.join(tmp, 'bad-skill');
  fs.mkdirSync(skillDir);
  for (const [name, contents] of Object.entries(files)) {
    fs.writeFileSync(path.join(skillDir, name), contents);
  }
  return { vendorDir: tmp, skillDir, cleanup: () => fs.rmSync(tmp, { recursive: true, force: true }) };
}

test('readSkill rejects discipline with no supported value', () => {
  const { vendorDir, cleanup } = makeFixture({
    'SKILL.md': '---\nname: bad-skill\ndescription: x\n---\n# x\n',
    'meta.yml': 'title: Bad\ndiscipline: not-real\ndate: "2025-01-01"\n',
  });
  try {
    assert.throws(
      () => readSkill('bad-skill', vendorDir),
      (err) => err instanceof GenerateSkillsError && /No supported discipline.*"not-real"/.test(err.message)
    );
  } finally {
    cleanup();
  }
});

test('readSkill accepts a list of disciplines and resolves the first supported one', () => {
  const { vendorDir, cleanup } = makeFixture({
    'SKILL.md': '---\nname: bad-skill\ndescription: x\n---\n# x\n',
    'meta.yml': 'title: Multi\ndiscipline:\n  - security\n  - development\n  - admin\ndate: "2025-01-01"\n',
  });
  try {
    const skill = readSkill('bad-skill', vendorDir);
    // "security" and "admin" aren't supported; "development" is, so it wins.
    assert.equal(skill.meta.discipline, 'development');
  } finally {
    cleanup();
  }
});

test('readSkill resolves the first supported discipline in declared order', () => {
  const { vendorDir, cleanup } = makeFixture({
    'SKILL.md': '---\nname: bad-skill\ndescription: x\n---\n# x\n',
    'meta.yml': 'title: Multi\ndiscipline:\n  - quality-assurance\n  - development\ndate: "2025-01-01"\n',
  });
  try {
    const skill = readSkill('bad-skill', vendorDir);
    assert.equal(skill.meta.discipline, 'quality-assurance');
  } finally {
    cleanup();
  }
});

test('readSkill rejects a list with no supported discipline', () => {
  const { vendorDir, cleanup } = makeFixture({
    'SKILL.md': '---\nname: bad-skill\ndescription: x\n---\n# x\n',
    'meta.yml': 'title: Bad\ndiscipline:\n  - security\n  - ops\ndate: "2025-01-01"\n',
  });
  try {
    assert.throws(
      () => readSkill('bad-skill', vendorDir),
      (err) => err instanceof GenerateSkillsError && /No supported discipline.*"security", "ops"/.test(err.message)
    );
  } finally {
    cleanup();
  }
});

test('readSkill fails clearly when SKILL.md is missing', () => {
  const { vendorDir, cleanup } = makeFixture({
    'meta.yml': 'title: x\ndiscipline: development\ndate: "2025-01-01"\n',
  });
  try {
    assert.throws(
      () => readSkill('bad-skill', vendorDir),
      (err) => err instanceof GenerateSkillsError && /Missing SKILL\.md/.test(err.message)
    );
  } finally {
    cleanup();
  }
});

test('readSkill fails clearly when meta.yml is missing', () => {
  const { vendorDir, cleanup } = makeFixture({
    'SKILL.md': '---\nname: x\ndescription: x\n---\n# x\n',
  });
  try {
    assert.throws(
      () => readSkill('bad-skill', vendorDir),
      (err) => err instanceof GenerateSkillsError && /Missing meta\.yml/.test(err.message)
    );
  } finally {
    cleanup();
  }
});

test('readSkill rejects missing required meta fields', () => {
  const { vendorDir, cleanup } = makeFixture({
    'SKILL.md': '---\nname: x\ndescription: x\n---\n# x\n',
    'meta.yml': 'discipline: development\n',
  });
  try {
    assert.throws(
      () => readSkill('bad-skill', vendorDir),
      (err) => err instanceof GenerateSkillsError && /Missing title/.test(err.message)
    );
  } finally {
    cleanup();
  }
});

test('readSkill names the offending file when SKILL.md frontmatter YAML is broken', () => {
  // Description split across lines without quoting — gray-matter rejects it.
  // Without hardening, the user got a raw YAMLException stack trace; with
  // hardening, they get "Invalid YAML frontmatter in <file>".
  const { vendorDir, cleanup } = makeFixture({
    'SKILL.md':
      '---\nname: x\ndescription: line one\nline two without quotes\n---\n# x\n',
    'meta.yml': 'title: x\ndiscipline: development\ndate: "2025-01-01"\n',
  });
  try {
    assert.throws(
      () => readSkill('bad-skill', vendorDir),
      (err) =>
        err instanceof GenerateSkillsError &&
        /Invalid YAML frontmatter in .*SKILL\.md/.test(err.message)
    );
  } finally {
    cleanup();
  }
});

test('readSkill names the offending file when meta.yml is malformed', () => {
  const { vendorDir, cleanup } = makeFixture({
    'SKILL.md': '---\nname: x\ndescription: x\n---\n# x\n',
    'meta.yml': 'title: ok\ndiscipline: development\ndate: "2025-01-01"\n  bogus: indent\n\t- mixed\n',
  });
  try {
    assert.throws(
      () => readSkill('bad-skill', vendorDir),
      (err) =>
        err instanceof GenerateSkillsError &&
        /Invalid YAML in .*meta\.yml/.test(err.message)
    );
  } finally {
    cleanup();
  }
});

test('readSkill rejects SKILL.md missing Claude Code required fields', () => {
  // SKILL.md must have name + description in its frontmatter — Claude Code
  // refuses to load skills without them.
  const { vendorDir, cleanup } = makeFixture({
    'SKILL.md': '---\nname: x\n---\n# x\n',
    'meta.yml': 'title: x\ndiscipline: development\ndate: "2025-01-01"\n',
  });
  try {
    assert.throws(
      () => readSkill('bad-skill', vendorDir),
      (err) =>
        err instanceof GenerateSkillsError &&
        /Missing 'description' in .*SKILL\.md/.test(err.message)
    );
  } finally {
    cleanup();
  }
});

// Git-backed fixtures: initialize a tmp directory as a git repo, create
// skill folders, and make commits with controlled author dates and
// User-Facing-Change trailers. Used to test gitMetaForSkill end-to-end.
function makeGitFixture() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-git-test-'));
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'Test',
    GIT_COMMITTER_EMAIL: 'test@example.com',
  };
  execFileSync('git', ['init', '--quiet', '-b', 'main', tmp], { env });
  execFileSync('git', ['-C', tmp, 'config', 'commit.gpgsign', 'false'], { env });

  function commit({ files, message, date }) {
    for (const [filePath, content] of Object.entries(files)) {
      const abs = path.join(tmp, filePath);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, content);
      execFileSync('git', ['-C', tmp, 'add', filePath], { env });
    }
    execFileSync('git', ['-C', tmp, 'commit', '-q', '-m', message], {
      env: { ...env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
    });
  }

  return {
    vendorDir: tmp,
    commit,
    cleanup: () => fs.rmSync(tmp, { recursive: true, force: true }),
  };
}

test('gitMetaForSkill returns nulls when not a git repo', () => {
  const { vendorDir, cleanup } = makeFixture({
    'SKILL.md': '---\nname: x\ndescription: x\n---\n# x\n',
    'meta.yml': 'title: x\ndiscipline: development\ndate: "2025-01-01"\n',
  });
  try {
    const result = gitMetaForSkill('bad-skill', vendorDir);
    assert.equal(result.lastUpdated, null);
    assert.deepEqual(result.changelog, []);
  } finally {
    cleanup();
  }
});

test('gitMetaForSkill derives lastUpdated from most recent commit', () => {
  const { vendorDir, commit, cleanup } = makeGitFixture();
  try {
    commit({
      files: { 'mine/SKILL.md': '---\nname: mine\ndescription: x\n---\n# m\n' },
      message: 'Initial',
      date: '2026-01-15T12:00:00Z',
    });
    commit({
      files: { 'mine/SKILL.md': '---\nname: mine\ndescription: y\n---\n# m\n\nupdated\n' },
      message: 'Tweak description',
      date: '2026-03-20T12:00:00Z',
    });
    const result = gitMetaForSkill('mine', vendorDir);
    assert.equal(result.lastUpdated, '2026-03-20');
  } finally {
    cleanup();
  }
});

test('gitMetaForSkill builds changelog from User-Facing-Change trailers, newest first', () => {
  const { vendorDir, commit, cleanup } = makeGitFixture();
  try {
    commit({
      files: { 'mine/SKILL.md': '---\nname: mine\ndescription: x\n---\n# m\n' },
      message: 'Initial commit\n\nUser-Facing-Change: Initial release of the mine skill\n',
      date: '2026-01-15T12:00:00Z',
    });
    commit({
      files: { 'mine/SKILL.md': '---\nname: mine\ndescription: x\n---\n# m\n\nv2\n' },
      message: 'Cosmetic typo fix', // no trailer — should not appear
      date: '2026-02-01T12:00:00Z',
    });
    commit({
      files: { 'mine/SKILL.md': '---\nname: mine\ndescription: x\n---\n# m\n\nv3\n' },
      message: 'Add new section\n\nUser-Facing-Change: Added quickstart section\n',
      date: '2026-03-10T12:00:00Z',
    });

    const result = gitMetaForSkill('mine', vendorDir);
    assert.equal(result.lastUpdated, '2026-03-10');
    assert.deepEqual(result.changelog, [
      { date: '2026-03-10', summary: 'Added quickstart section' },
      { date: '2026-01-15', summary: 'Initial release of the mine skill' },
    ]);
  } finally {
    cleanup();
  }
});

test('gitMetaForSkill respects scoped User-Facing-Change[<name>] trailers', () => {
  const { vendorDir, commit, cleanup } = makeGitFixture();
  try {
    // One commit touches two skills with two scoped trailers
    commit({
      files: {
        'a/SKILL.md': '---\nname: a\ndescription: x\n---\n# a\n',
        'b/SKILL.md': '---\nname: b\ndescription: x\n---\n# b\n',
      },
      message:
        'Sync skills\n\n' +
        'User-Facing-Change[a]: Added autocomplete to a\n' +
        'User-Facing-Change[b]: Renamed b helper script\n',
      date: '2026-04-01T12:00:00Z',
    });

    const a = gitMetaForSkill('a', vendorDir);
    assert.deepEqual(a.changelog, [
      { date: '2026-04-01', summary: 'Added autocomplete to a' },
    ]);

    const b = gitMetaForSkill('b', vendorDir);
    assert.deepEqual(b.changelog, [
      { date: '2026-04-01', summary: 'Renamed b helper script' },
    ]);
  } finally {
    cleanup();
  }
});

test('readSkill prefers meta.yml lastUpdated/changelog over git-derived values', () => {
  const { vendorDir, commit, cleanup } = makeGitFixture();
  try {
    commit({
      files: {
        'mine/SKILL.md': '---\nname: mine\ndescription: x\n---\n# m\n',
        'mine/meta.yml':
          'title: Mine\n' +
          'discipline: development\n' +
          'date: "2025-01-01"\n' +
          'lastUpdated: "2024-06-01"\n' +
          'changelog:\n' +
          '  - version: "1.0.0"\n' +
          '    date: "2024-06-01"\n' +
          '    summary: Manual entry\n',
      },
      message:
        'Initial\n\nUser-Facing-Change: Auto entry that should be ignored\n',
      date: '2026-04-01T12:00:00Z',
    });
    const skill = readSkill('mine', vendorDir);
    assert.equal(skill.meta.lastUpdated, '2024-06-01', 'manual lastUpdated wins');
    assert.equal(skill.meta.changelog.length, 1);
    assert.equal(skill.meta.changelog[0].summary, 'Manual entry');
  } finally {
    cleanup();
  }
});

test('readSkill preserves SKILL.md content verbatim', () => {
  // Trailing two-space hard line break must survive — markdown semantic
  const body = '---\nname: x\ndescription: x\n---\n# x\n\nline one  \nline two\n';
  const { vendorDir, cleanup } = makeFixture({
    'SKILL.md': body,
    'meta.yml': 'title: x\ndiscipline: development\ndate: "2025-01-01"\n',
  });
  try {
    const skill = readSkill('bad-skill', vendorDir);
    assert.equal(skill.skillBody, body, 'body must match upstream byte-for-byte');
  } finally {
    cleanup();
  }
});

// --- Sidecar meta.yml + source attribution -------------------------------
//
// A vendor repo whose skill folder ships only SKILL.md, plus a separate
// `_skills-meta/<name>/meta.yml` sidecar maintained in this repo.

const SIDECAR_SKILL_MD = '---\nname: ext\ndescription: A third-party skill\n---\n# ext\n';
const SIDECAR_META = 'title: From Sidecar\ndiscipline: design\ndate: "2026-05-01"\n';
const BUNDLED_META = 'title: From Bundle\ndiscipline: development\ndate: "2026-01-01"\n';

// A git-backed vendor checkout with an `ext/` skill folder, an `origin`
// remote, and an (initially empty) sidecar meta dir next to it.
function makeSidecarFixture({ remote = 'https://github.com/Lullabot/ext-skills.git', files = {} } = {}) {
  const repo = makeGitFixture();
  repo.commit({
    files: { 'ext/SKILL.md': SIDECAR_SKILL_MD, ...files },
    message: 'Add ext skill',
    date: '2026-04-01T12:00:00Z',
  });
  if (remote) {
    execFileSync('git', ['-C', repo.vendorDir, 'remote', 'add', 'origin', remote]);
  }
  const metaDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-meta-test-'));
  const head = execFileSync('git', ['-C', repo.vendorDir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  return {
    vendorDir: repo.vendorDir,
    metaDir,
    head,
    writeSidecar(contents) {
      fs.mkdirSync(path.join(metaDir, 'ext'), { recursive: true });
      fs.writeFileSync(path.join(metaDir, 'ext', 'meta.yml'), contents);
    },
    cleanup() {
      repo.cleanup();
      fs.rmSync(metaDir, { recursive: true, force: true });
    },
  };
}

test('readSkill falls back to a sidecar meta.yml when the skill folder has none', () => {
  const fx = makeSidecarFixture();
  try {
    fx.writeSidecar(SIDECAR_META);
    const skill = readSkill('ext', fx.vendorDir, fx.metaDir);
    assert.equal(skill.metaFrom, 'sidecar');
    assert.equal(skill.meta.title, 'From Sidecar');
    assert.equal(skill.meta.discipline, 'design');
    // Git-derived values still come from the vendor checkout.
    assert.equal(skill.meta.lastUpdated, '2026-04-01');
  } finally {
    fx.cleanup();
  }
});

test('readSkill uses the bundled meta.yml when there is no sidecar', () => {
  const fx = makeSidecarFixture({ files: { 'ext/meta.yml': BUNDLED_META } });
  try {
    const skill = readSkill('ext', fx.vendorDir, fx.metaDir);
    assert.equal(skill.metaFrom, 'bundled');
    assert.equal(skill.meta.title, 'From Bundle');
  } finally {
    fx.cleanup();
  }
});

test('readSkill prefers the bundled meta.yml when both it and a sidecar exist', () => {
  const fx = makeSidecarFixture({ files: { 'ext/meta.yml': BUNDLED_META } });
  try {
    fx.writeSidecar(SIDECAR_META);
    const skill = readSkill('ext', fx.vendorDir, fx.metaDir);
    assert.equal(skill.metaFrom, 'bundled');
    assert.equal(skill.meta.title, 'From Bundle');
    assert.equal(skill.meta.discipline, 'development');
  } finally {
    fx.cleanup();
  }
});

test('readSkill names both candidate paths when neither meta.yml exists', () => {
  const fx = makeSidecarFixture();
  try {
    assert.throws(
      () => readSkill('ext', fx.vendorDir, fx.metaDir),
      (err) =>
        err instanceof GenerateSkillsError &&
        /Missing meta\.yml/.test(err.message) &&
        err.message.includes(`${path.join(path.basename(fx.vendorDir), 'ext')}/meta.yml`) &&
        err.message.includes(path.join(path.basename(fx.metaDir), 'ext', 'meta.yml'))
    );
  } finally {
    fx.cleanup();
  }
});

test('readSkill reports validation errors against the sidecar file', () => {
  const fx = makeSidecarFixture();
  try {
    fx.writeSidecar('discipline: design\ndate: "2026-05-01"\n');
    assert.throws(
      () => readSkill('ext', fx.vendorDir, fx.metaDir),
      (err) =>
        err instanceof GenerateSkillsError &&
        /Missing title in .*skill-meta-test-.*ext[\\/]meta\.yml/.test(err.message)
    );
  } finally {
    fx.cleanup();
  }
});

test('readSkill rejects a sidecar-backed skill from a non-Lullabot repo', () => {
  const fx = makeSidecarFixture({ remote: 'https://github.com/someone-else/skills.git' });
  try {
    fx.writeSidecar(SIDECAR_META);
    assert.throws(
      () => readSkill('ext', fx.vendorDir, fx.metaDir),
      (err) =>
        err instanceof GenerateSkillsError &&
        /comes from someone-else\/skills/.test(err.message) &&
        /only accepted for repos owned by: Lullabot/.test(err.message)
    );
  } finally {
    fx.cleanup();
  }
});

test('readSkill rejects a sidecar-backed skill whose source cannot be determined', () => {
  const fx = makeSidecarFixture({ remote: null });
  try {
    fx.writeSidecar(SIDECAR_META);
    assert.throws(
      () => readSkill('ext', fx.vendorDir, fx.metaDir),
      (err) =>
        err instanceof GenerateSkillsError &&
        /Cannot determine the upstream GitHub repo/.test(err.message)
    );
  } finally {
    fx.cleanup();
  }
});

test('readSkill does not restrict the source of skills with a bundled meta.yml', () => {
  const fx = makeSidecarFixture({
    remote: 'https://github.com/someone-else/skills.git',
    files: { 'ext/meta.yml': BUNDLED_META },
  });
  try {
    const skill = readSkill('ext', fx.vendorDir, fx.metaDir);
    assert.equal(skill.source.repo, 'someone-else/skills');
  } finally {
    fx.cleanup();
  }
});

test('parseGitHubRemote accepts the GitHub remote forms git writes', () => {
  const want = { owner: 'Lullabot', repo: 'lullabot-skills' };
  assert.deepEqual(parseGitHubRemote('https://github.com/Lullabot/lullabot-skills.git'), want);
  assert.deepEqual(parseGitHubRemote('https://github.com/Lullabot/lullabot-skills'), want);
  assert.deepEqual(parseGitHubRemote('https://github.com/Lullabot/lullabot-skills/'), want);
  assert.deepEqual(parseGitHubRemote('git' + '@github.com:Lullabot/lullabot-skills.git'), want);
  assert.deepEqual(parseGitHubRemote('ssh://git' + '@github.com/Lullabot/lullabot-skills.git'), want);
  assert.deepEqual(parseGitHubRemote('https://x-access-token:abc' + '@github.com/Lullabot/lullabot-skills.git'), want);
  assert.deepEqual(parseGitHubRemote('https://github.com/Lullabot/x.y-skills.git'), { owner: 'Lullabot', repo: 'x.y-skills' });
});

test('parseGitHubRemote rejects non-GitHub and malformed remotes', () => {
  assert.equal(parseGitHubRemote(''), null);
  assert.equal(parseGitHubRemote(null), null);
  assert.equal(parseGitHubRemote('https://gitlab.com/Lullabot/skills.git'), null);
  assert.equal(parseGitHubRemote('https://github.com.evil.example/Lullabot/skills.git'), null);
  assert.equal(parseGitHubRemote('https://github.com/Lullabot'), null);
  assert.equal(parseGitHubRemote('/srv/git/skills.git'), null);
});

test('gitSourceForSkill links to the skill folder at the pinned commit', () => {
  const fx = makeSidecarFixture({ remote: 'git' + '@github.com:Lullabot/ext-skills.git' });
  try {
    const source = gitSourceForSkill('ext', fx.vendorDir);
    assert.deepEqual(source, {
      repo: 'Lullabot/ext-skills',
      commit: fx.head,
      shortCommit: fx.head.slice(0, 7),
      url: `https://github.com/Lullabot/ext-skills/tree/${fx.head}/ext`,
    });
  } finally {
    fx.cleanup();
  }
});

test('gitSourceForSkill links to the repo root when the skill is its own repo', () => {
  // A third-party skill added as its own submodule has SKILL.md at its repo
  // root. Model that by treating the git fixture itself as the skill folder.
  const { vendorDir: skillRepo, commit, cleanup } = makeGitFixture();
  try {
    commit({
      files: { 'SKILL.md': '---\nname: solo\ndescription: x\n---\n# solo\n' },
      message: 'init',
      date: '2026-04-01T12:00:00Z',
    });
    execFileSync('git', ['-C', skillRepo, 'remote', 'add', 'origin', 'https://github.com/Lullabot/solo-skill.git']);
    const head = execFileSync('git', ['-C', skillRepo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();

    const source = gitSourceForSkill(path.basename(skillRepo), path.dirname(skillRepo));
    assert.equal(source.repo, 'Lullabot/solo-skill');
    assert.equal(source.url, `https://github.com/Lullabot/solo-skill/tree/${head}`);
  } finally {
    cleanup();
  }
});

test('gitSourceForSkill returns null outside a GitHub checkout', () => {
  const { vendorDir, cleanup } = makeFixture({
    'SKILL.md': '---\nname: x\ndescription: x\n---\n# x\n',
  });
  try {
    assert.equal(gitSourceForSkill('bad-skill', vendorDir), null);
  } finally {
    cleanup();
  }
  const fx = makeSidecarFixture({ remote: 'https://gitlab.com/Lullabot/ext-skills.git' });
  try {
    assert.equal(gitSourceForSkill('ext', fx.vendorDir), null);
  } finally {
    fx.cleanup();
  }
});

test('buildPageContent emits skillSource frontmatter when the source is known', () => {
  const fx = makeSidecarFixture();
  try {
    fx.writeSidecar(SIDECAR_META);
    const page = buildPageContent(readSkill('ext', fx.vendorDir, fx.metaDir));
    const fm = require('gray-matter')(page).data;
    assert.deepEqual(fm.skillSource, {
      repo: 'Lullabot/ext-skills',
      commit: fx.head.slice(0, 7),
      url: `https://github.com/Lullabot/ext-skills/tree/${fx.head}/ext`,
    });
  } finally {
    fx.cleanup();
  }
});

test('buildPageContent omits skillSource when the source is unknown', () => {
  const { vendorDir, cleanup } = makeFixture({
    'SKILL.md': '---\nname: x\ndescription: y\n---\n# x\n',
    'meta.yml': 'title: X\ndiscipline: development\ndate: "2025-01-01"\n',
  });
  try {
    const page = buildPageContent(readSkill('bad-skill', vendorDir));
    assert.doesNotMatch(page, /^skillSource:/m);
  } finally {
    cleanup();
  }
});

test('readSkill attributes lullabot-skills folders to the pinned submodule commit', { skip: !vendorAvailable() }, () => {
  const skill = readSkill('cloudflare-tunnel');
  const head = execFileSync('git', ['-C', VENDOR_DIR, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  assert.equal(skill.metaFrom, 'bundled');
  assert.equal(skill.source.repo, 'Lullabot/lullabot-skills');
  assert.equal(skill.source.url, `https://github.com/Lullabot/lullabot-skills/tree/${head}/cloudflare-tunnel`);
});
