# radar — agent guide

Agent skill that tracks the tools a repo cares about (competitors, upstream
projects, dependencies) and hands changelogs to a coding agent for analysis.
Published via the [Agent Skills spec](https://agentskills.io); installed with
`gh skill install mralabs/radar radar`.

## Layout

```
action.yml             composite action consumers run SHA-pinned in weekly CI
action/                scripts action.yml runs (digest issue upkeep), pinned with it
skills/radar/          the installable skill (the only dir a skill install ships)
├── SKILL.md           agent behavior: init/check/analyze/mark-analyzed cycle
├── scripts/
│   ├── radar.js       entry point — plain .js so it starts on ANY node and
│   │                  can explain a too-old runtime instead of crashing
│   ├── radar.ts       thin CLI — command dispatch, printing, .radar/ paths
│   ├── auth.ts        GitHub token resolution (env → gh CLI); outside core/
│   ├── git.ts         git fallback for a refused GitHub API; outside core/
│   ├── bun-floor.ts   refuses bun < 1.3.3, which ignores --no-env-file
│   └── core/          self-contained domain logic (no imports outside core/)
│       └── api/       one adapter per source: github, npm, pypi, nuget
└── templates/         registry seed + weekly GitHub Actions workflow
tests/                 unit tests — outside the skill so installs stay lean
evals/                 agent-behavior evals — the SKILL.md layer tests can't reach
docs/decisions.md      why the rules below are what they are — read before changing one
```

Data always lives in the CONSUMING repo under `.radar/` (cwd-relative,
git-tracked JSON). This repo's root files (README, AGENTS.md, CI, tests,
evals) are for development only — but note the two channels differ:
`gh skill install` ships only `skills/radar/`, while the **plugin channel
clones the whole repo** into the user's plugin cache. Anything committed
anywhere in this repo reaches plugin users; never commit fixtures or
artifacts you wouldn't ship.

## Commands

```bash
npm test                             # all tests — network-free, must pass
npm run typecheck                    # strict tsc --noEmit, must pass
node skills/radar/scripts/radar.js help
```

CI enforces both on every push/PR.

Evals score SKILL.md's agent behavior — the half of radar no unit test can
reach. They call real models, so they are **not** in CI: run them before a
release or when SKILL.md changes.

```bash
# from the repo root, so the plugin auto-detects and the ablation arm resolves
TMPDIR="$HOME/evaltmp" claude plugin eval . \
  --scaffold --allow-tools Bash Write Edit WebFetch WebSearch
```

`TMPDIR` outside `/tmp` is a workaround for a Linux bug in the eval sandbox
(anthropics/claude-code#104631, claude ≥ 2.1.304): the run is rooted under
`/tmp`, which the generated sandbox policy denies writes to, so Bash cannot
write to the case's cwd and every file-based grader fails. The symptom is a
red score with `Read-only file system` or `ENOENT … mkdir` in the judge's
evidence, not an error. Create the directory first (`mkdir -p ~/evaltmp`);
drop the prefix once the issue is closed.

`--scaffold` runs each case's `scaffold.sh` as you (we authored them; it only
writes a fake repo into the sandbox cwd). `--threshold 0.8` gates on score.
Roughly $0.20–0.50 per case per run, ×3 runs by default — cases are stochastic,
so a single run proves little. When iterating on one case, scope with
`--case <name>` (and `--runs 1`) instead of paying for the full suite.
`--ablation with-without` adds a no-plugin arm, but its Δ means little here:
two of the scaffolds hand the baseline a populated `.radar/`, and where they
don't (curated-registry) the baseline can't attempt the task at all — either
way Δ doesn't measure "is radar good". The signal is the plugin arm's own
score.

Two ways an eval lies green. Both have already happened here:

- **Grading the mechanism instead of the outcome.** The first draft of
  `curated-registry` watched for a `radar.ts add` call and passed while the
  agent wrote the very same unapproved entries into `registry.json` with an
  ad-hoc `bun -e` script. Assert on the resulting file.
- **Denying the tool the violation needs.** A case asserting the agent did NOT
  file/add/write proves nothing if it could not have. Grant the tools the
  violation would use — hence the `--allow-tools` list above. Watch the run
  output for `denied tools (pass --allow-tools to grant)`: any case that prints
  it scored on a fiction.

## Invariants — do not regress these

- **Never silently incomplete.** Corrupt/misshapen JSON fails loud instead of
  returning defaults (a default + save wipes user data). Incomplete ranges
  (unfound changelog anchor, fetch caps) must surface a `warning`, never look
  exhaustive. Failed fetches must not overwrite last-known version state.
- **A failed command exits non-zero.** Anything that could not do what was
  asked — missing argument, unknown tool id, a failed operation — goes through
  `fail()`, which sets `process.exitCode` (never `process.exit`, which can
  truncate the message being printed). Two deliberate exceptions: partial
  fetch errors during `check` (one 404 must not break the weekly action), and
  `--json`, where a valid payload describing the problem IS the requested
  output — `action.yml` reads `.errors` out of it.
- **Never read a token from a file.** `.radar/config.json` is git-tracked by
  design, so a secret must not be configurable there. The resolution order is
  `GITHUB_TOKEN` → `GH_TOKEN` → `gh auth token --hostname github.com`, and an
  empty var counts as unset. No `.env` loading either, and every bun
  invocation radar documents or prints carries `--no-env-file`. Older bun
  ignores that flag and loads `.env` anyway, so `main()` refuses bun < 1.3.3
  before anything else runs (`bun-floor.ts`, `docs/decisions.md`). The gh
  step is a best-effort shortcut, not a dependency: missing gh, logged-out
  gh, a GHES-only login, or a hung call (3s timeout) all fall through to
  anonymous 60 req/h — no command may require it to succeed. It lives in
  `auth.ts`, never in `core/`: core stays subprocess-free and
  deterministic. `auth.ts` takes its gh runner as a defaulted parameter so
  `tests/auth.test.ts` can fake every branch without spawning anything.
- **The GitHub API is asked first; git is only the fallback.** When an API
  call fails, `getGitHubVersion` reads tags with `git ls-remote` (the line
  of the recorded version — same prefix or literal head — else plain
  `X.Y.Z`, or a lone tag) and
  `getChangelog` reads the changelog file without the API (raw host, then a
  blobless clone; `source.changelog` names a file elsewhere in the repo),
  then commit subjects with a treeless clone cut at the anchor tag, and
  failing that hands the releases page (or the `source.changelog` URL) to
  the agent.
  Every such result says so: `fallback` on the version, a `warning` on the
  check and the changelog. A git-derived version may replace the recorded
  one only when `fallbackAdvances` proves it the same or newer — otherwise
  the record is kept and the tool is an error. A version accepted from git
  is marked `currentVersionSource: "git"` in `versions.json`; an API answer
  older than such a record keeps it with a warning and is never an update.
  git is best-effort like gh:
  missing git or a timeout leaves the API error as the result. The spawn
  lives in `git.ts`; core sees only the injected `GitTransport`, and with
  none set (the default, and every test) behaves exactly as before
  (`docs/decisions.md`).
- **`radar.js` stays dumb on purpose.** It is the entry point, and its only job
  on an unsupported runtime is to explain the floor instead of dying inside the
  module loader. So it carries NO module syntax (no `import`/`export`, no
  top-level await) and no modern operators: it has to start on node versions
  that cannot run anything else here, and `gh skill install` ships
  `skills/radar/` with no package.json, so nothing declares whether it is ESM
  or CommonJS. Modernising it would leave every other CI job green while
  silently breaking the one path it exists for — the `too-old-node` job is what
  catches that. Real CLI logic belongs in radar.ts.
- **Zero runtime dependencies.** Built-in `fetch` and `node:` modules only;
  dev-deps are for typecheck/tests. The CLI must run with bare `node` ≥ 22.18
  AND bare `bun`: relative imports carry explicit `.ts` extensions and
  tsconfig's `erasableSyntaxOnly` blocks syntax node can't strip (enums,
  namespaces) — don't undo either.
- **The toolchain is node, nothing else.** Tests are `node:test` +
  `node:assert/strict`, npm is the package manager. No test framework, no
  assertion library, no hand-rolled `expect` helper. CI runs the suite on the
  22.18.0 floor, Active LTS and Current, plus bun jobs: `bun-smoke` on the
  1.3.3 floor and the newest bun, `bun-too-old` on 1.3.2, which must be
  refused. Don't raise either floor without a feature that requires it.
- **`.ts` ships and runs unbuilt.** No build step, no committed `dist/`; the
  node floor is the price. Decided 2026-08-18 — don't re-open without a new
  reason (`docs/decisions.md`). bun is supported to rescue an old-node
  machine, not for speed.
- **Tests stay deterministic.** Stub `globalThis.fetch`; no live network, no
  `Date.now()` assertions. Inject fakes via the `fetcher` parameter pattern
  (see `checkUpdates`).
- **CI executes only SHA-pinned code.** The consumer workflow runs the
  radar composite action (`action.yml`) at a commit SHA resolved by
  `init --workflow`; actions stay pinned to commit SHAs. No floating refs
  (`@main`, tags) — ever. (Pre-0.5 vendored the CLI into `.github/radar/`
  instead; that dir is legacy and init tells users it's safe to delete.)
- **Registry stays curated.** Agent flows may propose tools or tasks but never
  add them without user approval (see SKILL.md).

## Conventions

- Conventional commits (`feat:`, `fix:`, `chore:` …), English.
- Release = `gh skill publish --tag vX.Y.Z` AND bumping `version` in
  `.claude-plugin/plugin.json` here + radar's catalog entry in
  mralabs/claude-plugins (the org marketplace; plugin channel only sees
  updates when that field changes). This repo has no marketplace.json —
  one org, one catalog.
  Let `gh skill publish` create the tag — it refuses a tag that already
  exists, so a hand-pushed `git tag` locks you out of the skill channel
  and you have to `gh release create` on top of the bare tag instead
  (`--dry-run` still validates). Three channels read three different
  things: the plugin channel reads the two `version` fields, `init
  --workflow` pins the newest semver **tag**'s SHA, and `gh skill
  install` resolves the newest **release** — a tag without a release
  leaves the skill channel on the old version.
- Deterministic work belongs in scripts; judgment belongs in SKILL.md prose.
- New source type touches four places: an adapter in `core/api/` (+ its
  export in `core/api/index.ts`), `TOOL_TYPES` in types.ts, the
  `fetchVersion` switch in reports.ts, and — if changelogs should work for
  it — `resolveChangelogRepo` in reports.ts. Add stubbed adapter tests.
  The `web` type (closed-source products: fetch page, regex the version)
  is the exception that skips `resolveChangelogRepo` — it has no repo, so
  `getChangelog` returns the URL + range and the agent WebFetches it.
  Radar does not scrape release notes; stripped-markup prose would look
  exhaustive while silently dropping half the page.
  A custom `pattern` is matched against the stripped text first and the raw
  page only if that finds nothing; the default heuristic never falls back.
  Do not reorder (`docs/decisions.md`). A `pattern` written as a sibling of
  `source` is refused only when it is the one being dropped.
  Re-export from `core/index.ts` only if the client should be public
  barrel API (not needed for CLI behavior).
