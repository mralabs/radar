# radar

[![CI](https://github.com/mralabs/radar/actions/workflows/ci.yml/badge.svg)](https://github.com/mralabs/radar/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

Agent skill that tracks competitors, upstream tools and key dependencies of
your repo — checks versions, reads changelogs, and tells you what matters
for *your* project.

Works with any agent supporting the [Agent Skills spec](https://github.blog/changelog/2026-04-16-manage-agent-skills-with-github-cli/):
Claude Code, Codex, Cursor, Gemini CLI, Copilot, Antigravity.

## Install

**Claude Code** — as a plugin (central install, per-project enable):

```
/plugin marketplace add mralabs/claude-plugins
/plugin install radar@mralabs
```

On Claude Code ≥ 2.1.337 you can skip the marketplace and install straight
from this repo: `/plugin install mralabs/radar`.

**Any agent** — via the GitHub CLI:

```bash
gh skill install mralabs/radar radar                       # interactive — pick your agent
```

Or target an agent directly — the skill works anywhere the
[Agent Skills spec](https://agentskills.io) does (45+ hosts):

```bash
gh skill install mralabs/radar radar --agent claude-code
gh skill install mralabs/radar radar --agent codex
gh skill install mralabs/radar radar --agent opencode
gh skill install mralabs/radar radar --agent cursor
gh skill install mralabs/radar radar --agent gemini-cli
gh skill install mralabs/radar radar --agent github-copilot
# …plus Amp, Goose, Windsurf, Warp, Cline, Junie and more:
# gh skill install --help for the full list
```

Default scope is the current repo; add `--scope user` to install globally.

Requires `gh` ≥ 2.90 (the release that introduced `gh skill`); ≥ 2.106 recommended, which fixes [GHSA-q2rq-2r2v-2jm5](https://github.com/cli/cli/security/advisories/GHSA-q2rq-2r2v-2jm5) (`gh skill update` could install a same-named skill from a different repository). The bundled CLI runs on [bun](https://bun.sh)
or plain Node ≥ 22.18 — whichever is already installed.
No `gh`? Cloning this repo's `skills/radar/` into your agent's skills
directory works the same.

## Use

In any repo:

```
/radar init      # creates .radar/ (git-tracked), proposes what to track
/radar           # check → changelogs → analysis grounded in YOUR repo
/radar add <url> # track a new tool
/radar discover  # find new tools in your categories
/radar deep <x>  # research one tool in depth — tracked or not
```

Findings are reported, not filed. `/radar init` asks where 🔥/💡 items
should go (a task board, GitHub issues, a spec file) and remembers it —
but nothing gets created until you say so.

Deterministic work (version checks against GitHub/npm/PyPI/NuGet,
changelog fetching, state) runs in the bundled CLI (`scripts/radar.js`,
zero deps, bun or node). The agent does the judgment: compares changes
against your roadmap and code, produces recommendations. Changelogs come
from GitHub releases, falling back to the repo's `CHANGELOG.md`, then to
commits — always flagging when a range may be incomplete.

Optional weekly check via GitHub Actions: `/radar init --workflow` — keeps
a rolling "Radar digest" issue. Its body is the current state: how many
tools are pending and for how long ("8 tools pending, oldest for 14
weeks"), each change's size (major / minor / patch / prerelease /
unknown), and any check errors; body edits notify nobody. A comment — the
only thing that notifies — is posted once per newly crossed threshold: a
pending major version, a tool failing to check (a silently failing source
is a finding too), or a tool missing from the committed `.radar/` state.
GitHub notifications = your alerting, no infra; run summary in the Actions
tab. CalVer tools (`2025.x` → `2026.x`) count as major once a year.

CI never commits. `.radar/` changes only when you commit it after a local
`/radar` run, so the weekly check cannot conflict with your checkout; the
workflow asks for `contents: read`. Version history is recorded by local
checks only, so a tool you rarely check locally shows its pending age as a
lower bound (`≥`). The installed workflow is two `uses:` lines running the
radar composite action pinned to a commit SHA — nothing floating executes
in your CI, and Dependabot's `github-actions` ecosystem will PR pin
updates if enabled. Upgrading from a 0.7.x pin: the old action keeps
committing until you re-pin (`init --workflow --force`, which also drops
`contents: write`); the first run of the new action comments every active
alert once, then only new ones.

Want the analysis automated too? The installed `.github/workflows/radar.yml`
ends with commented-out steps running
[claude-code-action](https://github.com/anthropics/claude-code-action):
it analyzes the updates and the analysis is commented on the digest issue.
Uncomment them, add an `ANTHROPIC_API_KEY` repo secret, and pin the action
to a reviewed commit SHA (same supply-chain policy as the rest of the
workflow). The skill comes from radar at the same pinned commit, not from a
marketplace. The agent gets no GitHub write access and only the radar
commands the analysis needs, because changelogs are text from outside your
repo.

## Data layout (in the consuming repo)

```
.radar/
├── registry.json   # tracked tools: categories, features, curated notes
├── versions.json   # last-known versions + history
├── config.json     # taskSink — where 🔥/💡 findings get filed (never a token: this file is git-tracked)
└── report.md       # optional — the last run's full report, overwritten each time
```

The report normally goes to the chat. Ask for it in a file, or set
`"report": "file"` in `config.json`, and each run that analyzes something
also writes `.radar/report.md` — one file, overwritten, so the repo does
not collect a report per week. Unattended runs (a scheduled or cloud
session nobody is reading) write it always: it is how the findings reach
you, or the next agent, once the run's PR is merged.

To lift the anonymous 60 req/h GitHub API limit, set `GITHUB_TOKEN` (or
`GH_TOKEN`). With neither set, radar falls back to `gh auth token`, so a
machine already logged in to the gh CLI is authenticated without any setup —
and stays anonymous if gh is missing or logged out.

When the GitHub API refuses anyway — the rate limit, or a sandbox whose
proxy blocks `api.github.com` (Claude cloud sessions do, for every repo not
attached to the session) — radar falls back to `git`: versions from
`git ls-remote` tags, changelogs from the repo's `CHANGELOG.md`, and failing
that the commit subjects since the last analyzed version. Results obtained
that way are marked, since tags carry no release date and release notes are
only in the API. A tool that keeps its changelog elsewhere can say so in
`registry.json` — `"source": { "repo": "owner/repo", "changelog":
"docs/changelog.md" }`, or an `https://` page. Without `git` on the PATH the API error is
reported as before.

## License

MIT
