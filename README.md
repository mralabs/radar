# radar

[![CI](https://github.com/mralabs/radar/actions/workflows/ci.yml/badge.svg)](https://github.com/mralabs/radar/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

Agent skill that tracks competitors, upstream tools and key dependencies of
your repo — checks versions, reads changelogs, and tells you what matters
for *your* project.

Works with any agent supporting the [Agent Skills spec](https://github.blog/changelog/2026-04-16-manage-agent-skills-with-github-cli/):
Claude Code, Codex, Cursor, Gemini CLI, Copilot, Antigravity.

## Install

Radar runs on your machine, inside a repo: it needs Node ≥ 22.18 or
[bun](https://bun.sh) ≥ 1.3.3, whichever is already installed. Under bun it
runs as `bun --no-env-file`, so bun does not load the repo's `.env`; older
bun ignores that flag, so radar refuses it. Find your app below.

| You use | Install |
|---|---|
| Claude Code (terminal) | Plugin, see [Claude Code](#claude-code) |
| Claude Code in the Claude desktop app | Same plugin, from the app's menu, see [Claude Code](#claude-code) |
| Codex (CLI or desktop app) | `gh skill install mralabs/radar radar --agent codex` |
| Cursor, Gemini CLI, GitHub Copilot, OpenCode | `gh skill install mralabs/radar radar --agent <agent>`, see [Other agents](#other-agents) |
| An app that runs Claude Code or Codex for you | Install for the agent it runs, see [Apps that run agents](#apps-that-run-agents) |

### Claude Code

In the terminal:

```
/plugin marketplace add mralabs/claude-plugins
/plugin install radar@mralabs
```

On Claude Code ≥ 2.1.337 you can skip the marketplace and install straight
from this repo: `/plugin install mralabs/radar`.

In the Claude desktop app's Code tab, click **+** next to the prompt box
and choose **Add plugins** (or **Plugins → Browse plugins**). Local desktop
sessions read the same `~/.claude` as the terminal, so a plugin you
installed there is already available. Plugins installed at user or local
scope don't reach cloud sessions, and WSL sessions have no plugins.

### Other agents

Through the GitHub CLI, for any host of the
[Agent Skills spec](https://agentskills.io):

```bash
gh skill install mralabs/radar radar                       # interactive, pick your agent
gh skill install mralabs/radar radar --agent codex
gh skill install mralabs/radar radar --agent cursor
gh skill install mralabs/radar radar --agent gemini-cli
gh skill install mralabs/radar radar --agent github-copilot
gh skill install mralabs/radar radar --agent opencode
gh skill install mralabs/radar radar --agent claude-code   # skill only, no plugin
# …plus Antigravity, Amp, Goose, Windsurf, Warp, Cline, Junie and more:
# gh skill install --help for the full list
```

Default scope is the current repo; add `--scope user` to install for every
repo. In a repo, Codex, Cursor, Gemini CLI, Copilot and OpenCode all read
`.agents/skills/`, so one install there serves all of them. The Codex
desktop app uses the same skills as the Codex CLI.

Requires `gh` ≥ 2.90 (the release that introduced `gh skill`); ≥ 2.106 recommended, which fixes [GHSA-q2rq-2r2v-2jm5](https://github.com/cli/cli/security/advisories/GHSA-q2rq-2r2v-2jm5) (`gh skill update` could install a same-named skill from a different repository).
No `gh`? Copying this repo's `skills/radar/` into your agent's skills
directory works the same.

### Apps that run agents

Some desktop apps start Claude Code or Codex for you, often several at
once. Install radar for the agent the app runs (above) and its sessions
pick it up.
One exception: if the app is set to use its own home or config folder for
the agent, a user-scope install lands where it can't see it. Install into
the repo instead (the default scope).

Not supported: uploading radar as a skill to claude.ai chat. It needs a
local repo for `.radar/` and node or bun to run.

## Use

In any repo, ask your agent to run radar, or use the shortcut your app
offers: `/radar` in Claude Code, `$radar` in Codex.

```
/radar init      # creates .radar/ (git-tracked), proposes what to track
/radar           # check → changelogs → analysis grounded in YOUR repo
/radar add <url> # track a new tool
/radar discover  # find new tools in your categories
/radar deep <x>  # research one tool in depth — tracked or not
```

Findings are reported, not filed. `/radar init` asks where findings
worth a task should go (a task board, GitHub issues, a spec file) and remembers it —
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
lower bound: `pending since <date> or earlier (≥ N weeks)`, or `known for
under a week` while that date is under a week old. The installed workflow
is two `uses:` lines running the radar composite action pinned to a commit
SHA — nothing floating executes in your CI, and Dependabot's
`github-actions` ecosystem will PR pin updates if enabled. Upgrading from a 0.7.x pin: the old action keeps
committing until you re-pin (`init --workflow --force`, which also drops
`contents: write`); the first run of the new action comments every active
alert once, then only new ones.

The weekly check runs no AI agent. Analysis happens when you run `/radar`
locally, where you read the result before anything is filed. An agent in
CI would read changelogs, text written by third parties, with your
workflow's tokens in reach ([why](docs/decisions.md#no-ai-agent-in-the-weekly-workflow)).
Workflows installed before 0.9.5 end with a commented-out
claude-code-action step; it never worked, and you can delete it.

## Data layout (in the consuming repo)

```
.radar/
├── registry.json   # tracked tools: categories, features, curated notes
├── versions.json   # last-known versions + history
├── config.json     # taskSink — where findings get filed (never a token: this file is git-tracked)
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
and stays anonymous if gh is missing or logged out. radar does not read a
`.env` file: export the variable in the shell or CI job that runs it. bun
reads one by itself, which is why radar runs as `bun --no-env-file`.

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
