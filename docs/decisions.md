# Decisions

Why some rules in `AGENTS.md` are what they are. `AGENTS.md` states the rule;
this file keeps the reasoning and the history, so agents do not load it on
every session. The text below is moved verbatim from `AGENTS.md`.

## Exit codes

- **A failed command exits non-zero.** Anything that could not do what was
  asked — missing argument, unknown tool id, a failed operation — goes through
  `fail()`, which sets `process.exitCode` (never `process.exit`, which can
  truncate the very message being printed). Two deliberate exceptions: partial
  fetch errors during `check`, because one 404 must not break the weekly
  action, and `--json`, because a valid payload describing the problem IS the
  requested output — `action.yml` reads `.errors` out of exactly such a
  payload. This is worth stating because the bug class is invisible to a human:
  the error prints either way, and only a caller reading `$?` can tell. Thirteen
  paths shipped wrong for a long time before the CI step in `check` caught it.

## Node toolchain and shipping unbuilt `.ts`

- **The toolchain is node, nothing else.** Tests are `node:test` +
  `node:assert/strict`, npm is the package manager, and there is no test
  framework to install. Do not add an assertion library or reintroduce a
  hand-rolled `expect` helper — a homemade assertion layer is the one piece
  of test infrastructure whose bugs turn into false passes. CI runs the suite
  on three arms — the 22.18.0 floor, Active LTS, and Current — so the floor is
  tested rather than written down, and the Current arm warns early about type
  stripping, the mechanism the floor exists for. The floor is the oldest node
  that CAN run the sources, not the newest that is fashionable: don't raise it
  without a feature that actually requires it. A separate job smoke-runs the
  CLI under bun, because SKILL.md still offers bun as a runtime and that claim
  should be verified rather than assumed.
- **Shipping `.ts` and running it unbuilt is a priced decision, not a default.**
  It is why the node floor exists at all, and it is unusual: across the
  highest-star skill repos (superpowers, anthropics/skills, addyosmani,
  trailofbits, claude-plugins-official) the scripts agents invoke are Python or
  plain `.js`, and every `.ts` found in them turned out to be an example, a test
  sample, or a separately-run MCP server — none is executed as a skill script.
  The two TypeScript ones compile: dev-browser ships `bin/*.js` via npm, and
  claude-hud — same git-clone distribution as radar, so no install step runs —
  **commits `dist/`** and drops its floor to node >= 18. That is the alternative
  on offer, and its price is a build artifact that can silently go stale, which
  is the one thing "never silently incomplete" exists to prevent. radar pays a
  runtime floor instead. Don't re-open this without a new reason; both prices
  were compared on 2026-08-18.
  Nor is bun the escape from it: measured the same day, bun starts the CLI in
  52ms against node's 97ms, but radar's work is network-bound, so a real
  `check` came out 2% apart (1592ms vs 1623ms). bun is supported because it
  rescues an old-node machine, not because it is faster here.

## GitHub API first, git as the fallback

  Decided 2026-12-12, after radar's first run in a Claude cloud session: the
  sandbox proxy answered 403 for `api.github.com` on every repo not attached
  to the session ("GitHub access to this repository is not enabled for this
  session"), public ones included, while `git ls-remote` against the same
  repos worked. 39 of 55 tools went unchecked.
  Git is not the primary source because it knows less. Tags carry no release
  date (stale detection and pending-since need one), no notion of which tag
  the maintainers published as the latest release, and no release notes at
  all. It also needs a `git` binary, which the API path never did. So the
  order is fixed: API, and git only when the API call failed.
  The fallback picks the highest stable `X.Y.Z` tag, because
  `releases/latest` never returns a pre-release. That alone left 8 of 37
  GitHub tools unchecked on the first real cloud run (2026-12-12): repos
  that tag several products (`desktop-v2.0.16`, `rust-v0.175.0`,
  `schema-v1.36.1`) or dates (`release/2026-12-09`) have no plain tag to
  pick. Locally this never showed, because the API names the latest
  release whatever it is called. So the version on record is passed down as
  the line to follow. A dotted record follows every tag under its prefix
  (`X.Y` and `X.Y.Z` alike; a recorded pre-release goes on to later
  pre-releases and the stable release, a stable record only to stable
  ones). Any other record is split into a literal head and its trailing
  numbers, and only tags with that same head and the same kind of numbers
  are ordered. The head is literal on purpose: the first draft blanked every
  digit, and the review showed `x64-v1.5.0` then "advancing" to
  `x86-v1.0.0` — written to `versions.json` and held against the API's
  right answer, because 86 > 64 forever. Dates written month-first are
  refused, since their numbers do not sort. A repo with exactly one tag
  answers with it. A tag list alone cannot say which product line a repo's
  "latest" belongs to, so a tool with no record and several unordered tags
  stays an error until one API-capable run has recorded it. Known limit: a
  record like `v0.51.0rc2` or `3.5a` only follows its own form, so the
  stable `v0.51.0` is not seen from git — the next API run corrects it. The two can still disagree
  (a tag pushed before its release, monorepo tags like `pkg@1.2.3`, a
  backport published after a newer major), and a run that alternates between
  an API-capable machine and a blocked one would then report the same
  "update" back and forth. Hence `fallbackAdvances`: a git-derived version
  is accepted only when it is the recorded one or provably newer; anything
  else keeps the record and is reported as an error. The other direction
  needs the same care (the pre-release review caught it missing): a version
  accepted from git is marked `currentVersionSource: "git"`, and when the
  API answers again with an OLDER version the record stands with a warning
  instead of being reported as an update to a lower version — the tag git
  saw is simply not the published latest release yet. The mark clears when
  the API reports that version or a newer one. For the same reason
  tags that are not plain versions are an error rather than a `commit-<sha>`
  — the API would have named a tag there.
  Any API failure triggers it, not just 403: an anonymous rate limit is a
  403 too, and for a 5xx or a bad token git is still the better answer than
  none. When neither the API nor git gets a network answer three times
  before git has answered even once, git is switched off for the rest of the
  run so a dead network does not cost a git timeout per tool (one failure is
  not enough: a single deleted repo would turn the fallback off for the live
  ones); an HTTP answer does not trip that, since the proxy blocks per
  repo.
  Changelogs: release notes exist only in the API. Without it radar reads
  `CHANGELOG.md`/`CHANGES.md` from `raw.githubusercontent.com`, then with a
  `--depth 1 --filter=blob:none --no-checkout` clone plus `git show` (one
  commit, its trees, one blob — measured at ~2 s for a 1.6 MB changelog; a
  plain shallow clone downloads every file). If that yields nothing, the
  result is the releases URL and the range for the agent to fetch, the same
  hand-off `web` tools get.
  The first real run showed how often that last step is reached: 26 of the
  45 repo-based tools in that registry keep no changelog file at the repo
  root, and the cloud product in use offers no network setting to open the
  API or the release pages. Two additions followed. `source.changelog`
  names where a tool's changelog really is — a monorepo package's own file
  or a page — and is only ever a fallback, never a replacement for release
  notes, so setting it changes nothing where the API answers. (Reading the
  directory from npm's `repository.directory` was built and removed the
  same day: none of the four tracked monorepo packages declares it.) And
  when no file is readable, commit subjects since the anchor are read with
  `git clone --bare --filter=tree:0 --shallow-exclude=<tag>`: commits only,
  no trees, measured at about 2 s and 4 MB for 400 commits. Subjects are
  poor analysis material next to release notes, which is why the result
  says so in capitals and still names the page to fetch. `releases.atom` was considered and rejected: its
  bodies are HTML, and radar does not scrape release notes.

## The report file

  Decided 2026-12-12. An unattended run (a cloud routine that ends in a PR)
  produces the recommendations in a chat nobody reads, and a PR description
  caps at 65,536 characters, so the report needs a file. It is ONE file,
  `.radar/report.md`, overwritten per run: dated files would add ~52 a year
  to every consuming repo, and git already keeps the history — the same
  reasoning as the single rolling digest issue. It is not written on an
  ordinary interactive run, where the reply is the report. The CLI's own
  output is deliberately not saved: it can be regenerated from the committed
  `versions.json`, and locally (API reachable) it regenerates better than a
  blocked cloud session produced it. Only the analysis cannot be re-made.
  An unattended run marks a tool analyzed only if its analysis is in the
  written file; otherwise the next run would show it up to date and the
  findings would exist nowhere. The file is the agent's work, so the rules
  live in SKILL.md and are covered by the `report-file` eval, not a unit test.

## Evidence before a task

  Decided 2026-12-25, after feedback from a consuming repo: "a tracked tool
  shipped it" is not a reason to build it. A 💡 item without evidence from
  the project's own side is a design input and gets no new task. A committed
  roadmap item counts as evidence, because a project without users yet often
  has no other kind. So does code that already carries the problem, such as a
  workaround. "We lack it" does not count, or every idea would pass.
  There is no fourth class for design inputs: one line in the item says it.
  A defect that was only read in the code gets a reproduce-first task. The
  `evidence-gates-filing` eval covers both. On the text before this change
  its evidence graders already passed 3 of 3 runs, while the reproduce-first
  grader failed 3 of 3 (a plain fix was offered each time): the first rule
  pins behaviour, the second changes it.

## No `.env` loading

  Until 0.9.6 the CLI read `<cwd>/.env` of the consuming repo at startup
  and copied every `KEY=VALUE` into `process.env` that was not already
  set, swallowing any error. It was there since 0.1.0 and documented
  nowhere. It was removed in 0.9.7, without a replacement flag:

  - A `GITHUB_TOKEN` in `.env` was picked up silently, which is a token
    read from a file. The rule is env var, then gh, nothing else.
  - Every other secret in that file (database passwords, API keys for
    unrelated services) entered radar's process, and through `git.ts`,
    which spawns git with `...process.env`, every git child process.
    radar needs none of them.
  - A parse or read error was ignored, so a user could not tell whether
    their `.env` had been used.

  A user who kept the token in `.env` exports it instead (`export
  GITHUB_TOKEN=...`, or the CI job's `env:`), or logs in to gh.
  `tests/dotenv.test.ts` runs the CLI from a repo whose `.env` sets a
  token and an unrelated key and checks that neither reaches the process.

  node reads no `.env` unless asked to. bun does: it loads `.env`,
  `.env.{NODE_ENV}` and `.env.local` from the cwd before any script runs,
  so removing radar's own loader alone left the same leak on the other
  supported runtime (found in the review of this change). The off switch
  is `--no-env-file`, added in bun 1.3.3 (release notes, 2025-11-21).
  radar.js cannot turn it off from inside: by the time it runs, bun has
  already filled `process.env`. So every bun command radar documents
  (SKILL.md, README) carries the flag, the usage lines the CLI prints
  under bun carry it too (`RUNTIME` in radar.ts), and the bun floor is
  1.3.3. The CI bun job runs the CLI from a dir with a `.env` both ways:
  without the flag the file's keys arrive, which proves the check can see
  a leak, and with it neither the token nor the other key does.

  The floor is enforced, not only stated: `main()` in radar.ts refuses a
  bun older than 1.3.3 before it reads a token, calls the API or spawns
  git (`bun-floor.ts`). Older bun does not reject `--no-env-file`, it
  skips it and loads `.env` as usual, so a user who copies the documented
  command onto bun 1.3.2 is exactly as exposed as one who leaves the flag
  out. Read from bun's source at tag `bun-v1.3.2`: `src/cli/Arguments.zig`
  has no `--no-env-file` param (at `bun-v1.3.3` it is line 45, read at
  line 616), and `src/deps/zig-clap/clap/streaming.zig` lines 88-97 go on
  parsing after an unrecognized long flag, warning only when
  `warn_on_unrecognized_flag` is set, which defaults to `false` (line 2)
  and a plain `bun` run does not turn on. The `bun-too-old` CI job turns
  that reading into a measurement: on 1.3.2 the flag lets a `.env` key
  through, and radar refuses to run.

  Refused, not warned: by the time radar runs, bun has filled
  `process.env` from `.env`, so a warning followed by a normal run would
  send a `GITHUB_TOKEN` from that file to the API and hand every other
  key to the git children. Nothing leaves the process before the check.
  The check sits in radar.ts, not radar.js, because radar.ts can be run
  directly. A version string that does not parse is let through, as
  radar.js does for node: refusing there could block a runtime that
  works, and no such bun version is known. radar does not try to detect
  a bun ≥ 1.3.3 run without the flag.

## `web` source: pattern matching order

  A custom `pattern` is matched against the stripped text first and the raw
  page only if that finds nothing — the order is the whole design. Raw-only
  looked right (the pattern says where the version is) but regresses
  silently: `<meta content="Conductor 1.4.0">` outranks the body's 1.4.7,
  so the weekly check reports a version older than the page shows. Stripped
  first can only return what it always returned; the fallback exists for
  pages that keep the version nowhere else, like Mintlify's `<Update
  label="v0.22.0">`. The default heuristic never falls back — the strip is
  the only thing keeping "first version-shaped string" off asset URLs.
  A `pattern` written as a sibling of `source` is refused rather than
  dropped, but only when it is actually the one being dropped: beside a
  `source.pattern` that IS in effect it changes nothing, and failing there
  would break a working entry every week.

## No AI agent in the weekly workflow

  Until 0.9.4 the workflow template ended with a commented-out
  claude-code-action step for automated analysis. It never worked (it did
  not install the skill), and the pre-release review of an attempt to make
  it work showed it cannot be made safe by configuration alone:

  - The agent reads changelogs, which is text written by third parties.
  - In the prompt-driven mode, claude-code-action starts Claude with
    `--permission-mode auto`, which approves edits anywhere in the
    workspace. An `--allowedTools` list then grants, it does not restrict:
    an injected instruction can rewrite radar's own scripts and run them
    through the very rule that allows the CLI.
  - The action puts the job's GitHub token into Claude's environment, and
    the report would go verbatim to a public issue under the bot's name.

  A safe version needs a deny-by-default permission mode, a separate
  analysis job without write permissions, a scrubbed environment, a report
  outside the tracked tree, and the digest issue number from the action.
  That is a design of its own, not a template comment. Analysis stays
  local (`/radar`), where a person reads the result before anything is
  filed. `tests/template.test.ts` keeps the template agent-free.
