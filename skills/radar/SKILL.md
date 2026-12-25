---
name: radar
license: MIT
description: Track competitors, upstream tools and key dependencies of this repo — check versions, read changelogs, and produce recommendations grounded in THIS project's roadmap and code. Use for "/radar", "what's new in the ecosystem", "check competitors", or "did X release something".
---

# radar

Ecosystem tracking for the current repo. Deterministic work (version checks,
changelog fetching, state) is done by the bundled CLI; your job is the
**analysis layer**: read what changed, compare it against THIS project, and
say what matters.

All data lives in the consuming repo under `.radar/` (git-tracked JSON).
Run every command from the repo root.

```bash
node <skill-dir>/scripts/radar.js <command>
# node older than 22.18: bun 1.3.3 or newer, always with --no-env-file
bun --no-env-file <skill-dir>/scripts/radar.js <command>
```

Never drop `--no-env-file` under bun: without it bun loads the repo's
`.env` into radar, a token there included.

## First use in a repo: `/radar init`

1. Run `radar.js init`. The registry it creates is empty: every tool it
   will track comes from the proposal below, once the user approves it.
2. Read the project's context (README, CLAUDE.md/AGENTS.md, package
   manifest, roadmap docs) and **propose seed entries** per category:
   - `official` — tools the project builds on (for an agent-adjacent
     project, `anthropics/claude-code` is almost always first)
   - `competitors` — same-space products
   - `deps` — libraries whose breaking changes hurt
   - `inspiration` — idea sources

   In the same turn, offer the weekly automatic check — say what they'd
   get, not the flag: a GitHub Actions workflow that runs the check every
   week and keeps a rolling "Radar digest" issue showing what is pending
   and for how long. It comments (the part that notifies) only when
   something needs attention: a major version, a tool failing to check, or
   a tool missing from the committed `.radar/`. It never commits —
   `.radar/` is committed by the user after a local `/radar` run. The user
   won't know this exists unless you offer it.

   Also ask where findings should land later. 🔥/💡 is
   shorthand for you, not vocabulary for the user — they have not seen it
   defined. Ask with the meaning instead: changes that affect this repo,
   ideas worth adopting. Keep the plumbing invisible too: the user never
   hears "taskSink", "config" or "init". Look around FIRST (a task-board MCP tool, an issue tracker,
   a docs/specs dir, a TODO.md) and offer what you actually found as
   concrete choices in the user's own terms — "open tasks on your rigo
   board", "write a spec under docs/specs/" — plus the two always-valid
   defaults: "append to a markdown file in the repo" and "just report,
   file nothing". Never ask cold with abstract vocabulary.

   Then **stop and end your turn with that proposal.** Init is a two-turn
   flow: propose, wait, write. Ask everything you need in the first turn,
   so the user answers once. A tool the user has not named does not enter
   the registry — not via `radar.js add`, not via a hand-edit, not via a
   script. Listing what you already added is not proposing.
3. Once the user answers, add the approved entries via
   `radar.js add <type> <source> --category X` (types: github, npm, pypi,
   nuget, web). Use `web <url>` for anything with no repo and no package —
   a closed-source product that only publishes a release notes page. It
   tracks the first version-shaped string in that page's text; when that
   is the wrong number (a "2026" heading, a plan price) or the page's
   versions live only in markup, open `.radar/registry.json` and give the
   entry a pattern instead:
   `"source": { "url": "…", "pattern": "Conductor (\\d+\\.\\d+\\.\\d+)" }`.
   The pattern must sit **inside** `source`. Beside it nothing reads it,
   and radar refuses to check that tool rather than quietly falling back.
   A pattern is tried against the rendered text first and then against the
   page source, so it can also anchor on markup — a Mintlify changelog
   publishes versions only as `<Update label="v0.22.0">`, matched with
   `"pattern": "<Update label=\"v(\\d+\\.\\d+\\.\\d+)\""`.
   Verify against the live page before moving on — a wrong pattern reports
   phantom updates every week.
   If they said yes to the weekly check, run
   `radar.js init --workflow` — idempotent: existing `.radar/` data is
   untouched, it only installs the workflow. Then enrich each entry's `features` and `notes` fields in
   `.radar/registry.json` — these drive analysis quality. Close by
   relaying that knowledge, not just a version table: one or two lines
   per tool — what it is and what to watch for — so the user doesn't
   need a `deep` per tool just to know what they're now tracking.
4. Write `.radar/config.json`: `taskSink` = free text naming the sink the
   user picked (`"rigo board"`, `"GitHub issues"`, `"a spec file under
   docs/specs/"`). If they want findings reported and nothing more, write
   `null` — that is an answer, and recording it stops the main flow from
   asking again.

## Main flow: `/radar` (no args)

1. `radar.js check` — fetches latest versions, diffs against known state.
   No `.radar/` yet? The CLI says so and exits — don't improvise: run the
   `/radar init` flow above (propose, wait, write), then resume here.
   A tool's FIRST check records a baseline (`NEW — tracking from X`):
   tracking starts at the version first seen, past releases are not
   analyzed. Updates fire from the next release onward.
   `check` may end with a notice that the weekly workflow pins an older
   radar release. Relay it and offer `init --workflow --force` — but the
   old pin keeps working, so never run it unasked, and drop the subject
   if the user passes.
   Nothing to update, but `.radar/report.md` exists and its last line
   says filing is still open? An earlier run (usually an unattended one)
   left findings nobody has decided on. Say so, give the verdict lines,
   and go to step 4 with those items. A 💡 item there without an evidence
   line: look for the evidence first (step 3). If no item qualifies for an
   offer, set the last line to `Filing: nothing to file`. Any other last
   line: the report is history, leave it be.
2. For each tool WITH an update: `radar.js changelog <id>`. Do the same
   for every tool under "Not checked today, but still waiting for
   analysis": its check failed this time, yet an earlier check recorded a
   version nobody has analyzed, and that range is as much your work as
   today's updates. If you cannot read it either, list the tool as not
   analyzed — never leave it out because it showed up as an error. For `web`
   tools it hands back the page URL and the range instead of the notes —
   radar machine-checks only the version string there. WebFetch the page
   yourself and analyze that range; if the page shows nothing about those
   versions, say so rather than reporting on whatever it does show.
   When the GitHub API refuses, any tool can come back by a weaker route:
   its changelog file, then commit subjects, and with neither readable
   the same hand-off — a URL (the releases page, or the page the registry
   names) and the range. Fetch it; if you cannot, report that tool as not
   analyzed.
   Relay every `⚠` line — a changelog read "as a raw file" or "with git"
   did not include GitHub release notes. When the same cause (a refused
   GitHub API) stands behind many of them, state that cause once, with
   its text, and then say per tool only what differs: how it was read
   (changelog file, commit subjects), and whether the range was cut or
   the anchor not found. Repeating one long sentence under every tool
   hides the warnings that are different. A result of commits marked
   "commit subjects read with git, NOT release notes" is the thinnest
   material radar hands over: try the URL it names first, analyze what
   the subjects do show, and say in the report that this tool was read
   from commit subjects only.
3. Analyze. For every meaningful change, ground it in this project:
   - Read the relevant part of THIS repo (roadmap, the subsystem the
     change touches) before claiming impact.
   - Classify: 🔥 affects us directly / 💡 feature worth adopting /
     ✅ irrelevant (say so in one line, don't pad). A defect in this
     project that a release points to is 🔥, not 💡.
   - A defect in this repo that you read in the code but did not run: say
     so, and make its next step "reproduce first, fix only if it reproduces",
     in the report and in the task you offer, however small the fix looks.
     (A vulnerable dependency version is not this case: its next step is
     the upgrade.)
   - Every 💡 item carries one evidence line from this project's own side:
     an issue, user feedback, a measurement, a committed roadmap item, or
     code that already carries the problem (such as a workaround the
     release makes unnecessary). None? Write "no evidence from your own
     users found" and report it as a design input, without a next step.
     That a competitor has it, or that this project lacks it, is not
     evidence.
   - For 💡 items with evidence: state what the competitor did, how it
     maps to this project's architecture, and a concrete next step.
     Exploring to get there is fine — download a package to read its
     source, prototype to verify a claim — but do it in a temp dir
     OUTSIDE the repo, never in the working tree. Needs this repo's own code? Use a temp git
     worktree (`git worktree add /tmp/radar-exp && …` , remove after) —
     full repo, zero footprint in the user's checkout. Cleanup-later on
     the working tree is not a plan (interrupted turns leave junk, and
     undo can eat the user's uncommitted changes); the repo only ever
     receives the report, and implementation starts when the user asks.
4. Read `taskSink` from `.radar/config.json` and offer to file the 🔥
   items and the 💡 items with evidence there — it names the sink in the
   user's own words, so honor it
   (`"rigo board"` → the board's MCP tools, `"GitHub issues"` → `gh`).
   `null` means the user already said report-only: skip this step. Field
   absent means the question was never answered (an init that didn't
   finish, or a config from before `taskSink`) — don't guess a sink, and
   don't surface the plumbing: no "taskSink", no config paths, no "init
   didn't finish", and no 🔥/💡 in the question itself — say what they
   mean. Do what init does: look around the repo, then ask in
   plain words with the concrete options you found ("open tasks on your
   board", "append to a markdown file", "just report — I won't ask
   again"). Record the answer silently so this is the last time.

   Offer, never act: no task, issue or file gets created until the user
   says yes. A `taskSink` records WHERE findings go if the user wants
   them filed, not standing permission to file them. A design input gets
   no new task unless the user asks for one; offer it at most as a note on
   an existing task that covers it.
5. `radar.js mark-analyzed <id>` for each tool you covered, so the next
   run only surfaces new material.

Report format: lead with the one-line verdict per tool, details after.
No boilerplate — a tool with nothing relevant gets one ✅ line.

## The report file: `.radar/report.md`

Normally your reply IS the report and no file is written — a run should
not leave a diff nobody asked for. Write the report to `.radar/report.md`
as well when any of these holds:

- `.radar/config.json` has `"report": "file"`;
- the user asks for the report in a file (a standing wish — "from now on"
  — is recorded as `"report": "file"`, silently, like `taskSink`);
- nobody will read your reply or answer a question: the run's
  instructions say it is scheduled, automated or unattended. A user who
  asks you to run radar and commit the result is still there — that is
  not this case.

Rules for the file:

- **One file, overwritten.** It holds this run's whole report — no dated
  copies, no appending; git history keeps the earlier ones.
- **Only when this run analyzed something.** With no tool analyzed, leave
  an existing file alone: it may hold findings nobody has acted on yet.
- **Written for a reader without this conversation** — a person, or
  another agent picking the work up elsewhere. Start with the date and
  one line saying what 🔥 / 💡 / ✅ mean. Per tool: the range (`1.8.10 →
  1.9.0`), the verdict, each item with the project fact it is grounded in
  and its next step (a design input: its missing evidence), and what you
  actually read (release notes, a changelog file, a page you fetched).
  Copy every `⚠` line from the CLI verbatim, from `check` and from
  `changelog`. End with a **Not analyzed** section — every tool with
  an update you could not cover and why (check error, unreadable changelog).
- **The last line is the filing status**, exactly one of: `Filing: open`
  (nobody has been asked yet), `Filing: done — <where>`, `Filing:
  declined`, or `Filing: nothing to file` (no item qualifies for an
  offer, or the user chose report-only). When step 4 gets its answer —
  in this run or a later one — update that line; it is the one edit
  allowed to a report you are not rewriting, and what keeps the next run
  from offering the same items again.
- **Unattended, nobody can say yes.** Step 4 files nothing and the last
  line is `Filing: open`, or `Filing: nothing to file` where that
  applies. In step 5, `mark-analyzed` only the tools whose analysis is in
  the written file — a tool marked without a written report is a finding
  lost.
- When the run commits, the file goes in with the rest of `.radar/`, and
  the commit or PR text points at it instead of repeating it.

## Other commands

| Ask | Do |
|-----|----|
| `/radar help` | Explain how radar works in your own words: the init → check (NEW baseline) → changelog → analyze → mark-analyzed cycle, the optional weekly CI issue flow (CI never commits; the issue body is the current state, a comment only for a new major, a failing check or a tool missing from the committed `.radar/`; the user commits `.radar/` after a local run), and what `.radar/` holds. Use examples from THIS repo's registry. `radar.js help` prints the CLI reference |
| `/radar add <url or name>` | Infer type/source, `radar.js add`, then fetch the README and fill `features`/`notes` in the registry. No repo and no package — a product site — is the `web` type: find its changelog/release notes page (not the marketing page) and add that URL |
| `/radar discover` | Web-search for new tools in the registry's categories; propose candidates with stars + one-liner; add only what the user approves. `discover` scans a category broadly; `deep` drills into one named tool |
| `/radar deep <id or name/url>` | Read the tool's README, docs, recent releases, and its most-reacted open issues (top pain points and requested features — not the full list); report how it compares to this project. **Tracked** (id matches the registry): also update its `features`/`notes` and refresh `stars` (they're recorded at add time and go stale otherwise). **Untracked** (a name or URL): the research is identical — it runs off the web, not the registry — so do it anyway, then close with a reasoned add/skip recommendation and a category. Add only via `radar.js add`, only if the user says yes |
| `/radar list` / `show <id>` / `history <id>` | Run the CLI command, relay output |

## Notes

- `.github/workflows/radar.yml` exists only because `init --workflow` was
  run — it belongs to the optional weekly CI check, not to the skill
  install channel; deleting it removes the check cleanly, local `/radar`
  use is unaffected. It runs the `mralabs/radar` composite action pinned
  to a commit SHA. A `.github/radar/` dir is the pre-0.5 vendored CLI —
  but check radar.yml first: the pre-0.5 workflow RUNS that dir. If
  radar.yml references `.github/radar/`, delete both together and re-run
  `init --workflow`; only then is the dir safe to remove.
- GitHub API is rate-limited (60/h anonymous). Radar authenticates from
  `GITHUB_TOKEN`/`GH_TOKEN`, or falls back to `gh auth token` when neither
  is set. It never reads a `.env` file (under bun only with
  `--no-env-file`): a token kept there must be exported to reach radar.
  If checks error, run `radar.js rate-limit` —
  it shows the current quota and whether the run is authenticated at all.
- Where the GitHub API is refused outright (a cloud session whose proxy
  allows `api.github.com` only for its own repos answers 403), radar reads
  versions from git tags instead and marks them `(via git — API
  unavailable)`. Those versions have no release date and a tag is not
  always a published release — say so when you report them. A tool whose
  git tags disagree with the recorded version is an error, not an update.
- A tool whose changelog is not `CHANGELOG.md` at its repo root — a
  monorepo package's own file, a file under `docs/`, a page on the
  project's site — can say where it is, inside `source` in
  `.radar/registry.json`:
  `"source": { "repo": "owner/repo", "changelog": "docs/changelog.md" }`,
  for an npm tool
  `"source": { "package": "pinia", "changelog": "packages/pinia/CHANGELOG.md" }`,
  or an `https://` page as the value. Radar uses it when release notes
  cannot be read; it never replaces them. Set a file path when a changelog
  result says no changelog file was reachable and you have found and
  opened the real one in that repo — this is enrichment like `notes`, not
  a new entry, so it needs no approval; tell the user what you set. A
  page URL is different: later runs are told to fetch it, so propose it
  and let the user confirm.
- Registry `notes`/`features` are curated knowledge, not cache — improve
  them whenever a deep-dive teaches you something.
- Never auto-add tools or auto-create tasks; the registry stays curated
  by the user.
