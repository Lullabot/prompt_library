# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

This is a Prompt Library built with 11ty (Eleventy) static site generator and hosted on GitHub Pages. It organizes AI prompts, rules, project configurations, workflow states, agents, and skills across different disciplines (Development, Project Management, Sales & Marketing, Content Strategy, Design, Quality Assurance).

## Essential Commands

```bash
# Development
npm start          # Start development server at http://localhost:8080
npm run build      # Build static site to _site directory

# Git workflow for contributing
git checkout -b <issue-number>--<issue-title>  # Create feature branch
git push -u origin <branch-name>               # Push branch
gh pr create                                    # Create pull request
```

## Architecture & Content Structure

### Content Organization
Content is organized by discipline and type:
```
<discipline>/<content-type>/<filename>.md

Disciplines: development, project-management, sales-marketing, content-strategy, design, quality-assurance
Content Types: prompts, rules, project-configs, workflow-states, resources, agents, skills
```

### Required Frontmatter
All content files require this structure:
```yaml
---
title: "Title Here"
description: "Clear description"
date: "YYYY-MM-DD"
layout: "markdown.njk"
discipline: "<matching-parent-directory>"
contentType: "<matching-immediate-parent>"
tags:
  - relevant
  - tags
# Optional versioning fields:
version: "1.0.0"           # Semantic version (MAJOR.MINOR.PATCH)
lastUpdated: "YYYY-MM-DD"  # Date of last substantive change
changelog:                  # Version history, ordered newest-first
  - version: "1.0.0"
    date: "YYYY-MM-DD"
    summary: "Description of changes"
---
```

### Special Formatting for Prompts
Prompt files in `*/prompts/` directories must wrap content in five backticks:
```
---
frontmatter...
---
`````
Prompt content here
`````
```

### Skill Source: lullabot-skills submodule

Skills are **not** authored directly in this repo. They live upstream in [Lullabot/lullabot-skills](https://github.com/Lullabot/lullabot-skills), which is also published as a Claude Code skill bundle (clone into any project's `.claude/skills/`). This repo consumes that bundle via a git submodule at `_skills-vendor/` and generates the discipline-organized skill pages at build time.

To edit a skill: open a PR against `Lullabot/lullabot-skills`. When it merges to `main`, the upstream `notify-prompt-library` workflow fires a `repository_dispatch` here, the `bump-skills` workflow updates the submodule pointer, and the site rebuilds — no manual bump needed.

To add a new skill: add a folder to `Lullabot/lullabot-skills` containing `SKILL.md` + `meta.yml` (and any resource files). Same auto-bump flow picks it up on merge.

To bump manually (e.g. while developing locally): `git submodule update --remote _skills-vendor && git add _skills-vendor`.

**Build flow:**
1. `npm start` / `npm run build` triggers `prestart` / `prebuild` → `node scripts/generate-skill-pages.js`
2. Generator walks `_skills-vendor/*/`, reads `SKILL.md` + `meta.yml` (from the skill folder, or the `_skills-meta/` sidecar — see below), writes `<discipline>/skills/<name>.md` (prompt-library frontmatter wrapping the SKILL.md body in five backticks) and copies resource files to `<discipline>/skills/<name>/`
3. For each skill, generator queries `git log` of the submodule to derive `lastUpdated` (most recent commit touching the folder) and `changelog` entries from `User-Facing-Change:` commit trailers (see below). `meta.yml` values always win.
4. Generator reads the skill folder's `origin` remote and checked-out commit (`git remote get-url origin` + `git rev-parse HEAD`) and adds a `skillSource` frontmatter field. The skill page renders it as a "Source" line (e.g. `Lullabot/lullabot-skills @ 4c78971`) linking to the skill folder on GitHub at that pinned commit. Skills not checked out from a GitHub remote get no Source line.
5. Eleventy renders pages and (post-build) extracts raw `SKILL.md` + zip archives, same as before

Generated skill files are gitignored. Don't edit them — the next build wipes and regenerates.

**Sidecar `meta.yml` for third-party skills.** A skill repo that doesn't follow our convention ships only `SKILL.md`. Its metadata can instead live in this repo at `_skills-meta/<name>/meta.yml` (same fields as a bundled `meta.yml`):

```text
_skills-vendor/
  xhgui-analyze/         # submodule, contains only SKILL.md
    SKILL.md

_skills-meta/
  xhgui-analyze/
    meta.yml             # discipline, title, date, tags — maintained here
```

Lookup order is `_skills-vendor/<name>/meta.yml` first, then `_skills-meta/<name>/meta.yml`; a bundled `meta.yml` always wins, so lullabot-skills stays authoritative for its own skills. If neither exists the build fails and names both paths. A sidecar is only accepted when the skill folder's `origin` is a GitHub repo owned by `Lullabot` (`SIDECAR_ALLOWED_OWNERS` in `scripts/generate-skill-pages.js`): a sidecar bypasses lullabot-skills review, so the content itself must come from a repo we control. A sidecar-backed skill from any other owner, or one whose `origin` can't be read, fails the build.

**Changelog convention.** Commits to `lullabot-skills` that should surface on the public site include a `User-Facing-Change:` trailer:

```
Add gollum link reference

User-Facing-Change: Added gollum link syntax reference for handling broken wiki links
```

For commits that touch multiple skills, scope the trailer:

```
User-Facing-Change[github-wiki]: Added gollum link reference
User-Facing-Change[gws-cli]: Reformatted description for clarity
```

Cosmetic / internal commits (typo fixes, refactors, hygiene) omit the trailer and don't appear in the public changelog. Manual `changelog` entries in `meta.yml` override git-derived ones.

**Initial submodule setup:** new clones need `git submodule update --init --recursive` (or `git clone --recurse-submodules`).

**CI history requirement:** because `lastUpdated` and `changelog` are derived from `git log` inside `_skills-vendor/`, CI must check out the submodule with full history. `actions/checkout` defaults to `fetch-depth: 1` (shallow), which makes `git log -- <skill>/` return nothing for many skills. The `deploy.yml` workflow sets `fetch-depth: 0` for this reason — preserve that if you fork. The Tugboat config also relies on the default full clone.

### Skill Resources

Resources are automatically:
- Copied to the build output via 11ty passthrough copy
- Discovered and displayed on the skill's page with download links
- Served as static files (no processing)

Supported resource file types: `.sh`, `.yml`, `.yaml`, `.json`, `.py`, `.rb`, `.js`, `.txt`, `.cfg`, `.conf`, `.toml`, `.md`, `.zip`.

Skills with resource directories automatically get a "Download All Resources (.zip)" button on their page, generated at build time.

### Raw Markdown Endpoints

All content types generate raw markdown files at build time for agent consumption. These files strip frontmatter and serve only the usable content:

| Content Type | Raw File | Example URL |
|---|---|---|
| Skills | `SKILL.md` | `/development/skills/cloudflare-tunnel/SKILL.md` |
| Prompts | `PROMPT.md` | `/development/prompts/adr/PROMPT.md` |
| Rules | `RULE.md` | `/development/rules/code-quality/RULE.md` |
| Agents | `AGENT.md` | `/development/agents/code-review-assistant/AGENT.md` |
| Project Configs | `CONFIG.md` | `/development/project-configs/drupal-setup/CONFIG.md` |
| Workflow States | `WORKFLOW.md` | `/<discipline>/workflow-states/<slug>/WORKFLOW.md` |
| Resources | `RESOURCE.md` | `/<discipline>/resources/<slug>/RESOURCE.md` |

Each content page includes a collapsible "Use with your agent" section with copy-pasteable URLs and instructions tailored to the content type.

### Versioning

All content types support optional version tracking via frontmatter fields:

- **`version`**: Semantic version string (`MAJOR.MINOR.PATCH`, e.g., `"1.2.0"`). Build warns if format is invalid.
- **`lastUpdated`**: Date of the most recent substantive change, distinct from `date` (creation date). Build warns if `version` is set but `lastUpdated` is missing.
- **`changelog`**: Array of version history entries, each with `version`, `date`, and `summary`. Ordered newest-first by convention.

All fields are optional. Existing content without versioning builds and renders normally. The build emits `console.warn` for validation issues but never fails.

Content pages display a version badge and "Updated" date when present, plus a collapsible changelog section. Collection listings show an "Updated" badge for items with `lastUpdated` within the last 30 days.

## Design System

The site uses the [Lullabot App Design System](https://github.com/Lullabot/lullabot-app-design-system), vendored in `assets/ds/` (version noted in `README.md`). Follow its `DESIGN.md` and `skill/SKILL.md` for any UI work.

- **Never edit `assets/ds/`.** Update it by copying a newer release over it.
- **Use `.ds-*` classes and `--ds-*` tokens** for color, type and shape. `assets/css/site.css` is for layout (`.pl-*` classes) and the few patterns marked `GAP` that the system lacks.
- **Rules that are easy to break:** red only on outlines, rules, underlines and hover fills; square corners; no resting shadows or hover lift; never remove the focus ring; tables for listings.
- **Page headers live in `_layouts/base.njk`.** Pages set `title`, `description` (the lede), and optionally `eyebrow` and `heading` in front matter. Don't add an `<h1>` to a page body.
- **Dark mode** keys off `data-theme` on `<html>`, set by `assets/ds/theme.js`. Append `?theme=light` or `?theme=dark` to any URL to force a theme for screenshots.
- Rendered Markdown gets `.ds-link`, `.ds-callout` and a scrolling table wrapper from the `amendLibrary("md", …)` block in `.eleventy.js`.

## Key Configuration Files

- `.eleventy.js`: Main 11ty configuration, defines collections, filters, and build settings
- `.github/workflows/deploy.yml`: GitHub Actions deployment to gh-pages branch
- `.tugboat/config.yml`: PR preview environments configuration
- `.cursor/rules/prompt-library-requirements.mdc`: Detailed content requirements
- `llms.txt`: Compressed project structure file for AI context (auto-generated, contains all project files)

## Deployment

The site automatically deploys to GitHub Pages when changes are pushed to the main branch. PR preview environments are created via Tugboat for visual testing.

## Content Submission

GitHub issue templates are available for submitting new content:
- Prompts: `.github/ISSUE_TEMPLATE/prompt-submission.yml`
- Rules: `.github/ISSUE_TEMPLATE/rule-submission.yml`
- Project Configs: `.github/ISSUE_TEMPLATE/project-config-submission.yml`
- Workflow States: `.github/ISSUE_TEMPLATE/workflow-state-submission.yml`
- Agents: `.github/ISSUE_TEMPLATE/agent-submission.yml`

Skill submissions go to the upstream [Lullabot/lullabot-skills](https://github.com/Lullabot/lullabot-skills) repo, not this one.

Programmatic submissions can be made via repository_dispatch events (see `.github/workflows/slack_submit.yml`).

## AI Context File (llms.txt)

The `llms.txt` file is an auto-generated compressed representation of the entire project structure and contents. It serves as a comprehensive context file for AI assistants (like Claude, GPT, etc.) to understand the complete codebase in a single file.

### Purpose
- Provides full project context to AI assistants without requiring multiple file reads
- Includes all relevant code files, documentation, and configuration
- Enables AI assistants to have a complete understanding of the project architecture and implementation

### Contents
The file contains:
- Complete project file structure
- All source code files (.js, .html, .css, .md, .json, .yaml, etc.)
- Configuration files
- Documentation
- Templates and layouts

### Usage
When working with AI assistants on this project, the llms.txt file can be provided as context to give the assistant a complete understanding of the codebase. This is particularly useful for:
- Code reviews and analysis
- Debugging assistance
- Feature implementation guidance
- Architecture discussions

Note: This file is auto-generated and should not be edited manually. It's created by processing all project files and compressing them into a single context file.
