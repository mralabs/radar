/**
 * Digest issue lifecycle — runs action/update-digest-issue.sh against a stub
 * gh on PATH. Nothing reaches GitHub; the stub keeps the issue in files.
 */

import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, existsSync, rmSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), '..', 'action', 'update-digest-issue.sh')

// State: issues/<n>/{state,title,body,labels,comments}, labels/<name>/{color,description}
// plus a log of issue writes.
// `issue list` hands the real jq the --jq filter, newest issue first, as gh does.
const STUB_GH = `#!/usr/bin/env bash
st=$GHSTATE
flag() { f=$1; shift; while [ $# -gt 0 ]; do [ "$1" = "$f" ] && { printf '%s' "$2"; return; }; shift; done; }
has() { f=$1; shift; for a; do [ "$a" = "$f" ] && return 0; done; return 1; }
i=$st/issues/$3
case "$1 $2" in
  "issue list")
    want=$(flag --state "$@")
    for n in $(ls "$st/issues" 2>/dev/null | sort -rn); do
      d=$st/issues/$n
      [ "$(cat "$d/state")" = "$want" ] && grep -qx radar "$d/labels" || continue
      jq -n --argjson number "$n" --rawfile title "$d/title" --rawfile body "$d/body" '{number: $number, title: $title, body: $body}'
    done | jq -rs "$(flag --jq "$@")"; exit 0;;
  "label create")
    # gh 2.97's own refusal text; --force overwrites, as gh does
    if [ -f "$st/fail-label" ]; then echo "HTTP 403: Resource not accessible by integration" >&2; exit 1; fi
    l=$st/labels/$3
    if [ -d "$l" ] && ! has --force "$@"; then
      echo "label with name \"$3\" already exists; use \`--force\` to update its color and description" >&2; exit 1
    fi
    mkdir -p "$l"; flag --color "$@" > "$l/color"; flag --description "$@" > "$l/description"; exit 0;;
  "issue reopen") echo open > "$i/state"; echo reopen >> "$st/log";;
  "issue create")
    n=$(( $(ls "$st/issues" | wc -l) + 1 )); i=$st/issues/$n; mkdir -p "$i"
    echo open > "$i/state"; echo radar > "$i/labels"
    flag --title "$@" > "$i/title"; flag --body "$@" > "$i/body"; echo create >> "$st/log";;
  "issue view") cat "$i/body";;
  "issue edit") flag --body "$@" > "$i/body"; echo edit >> "$st/log";;
  "issue comment")
    if [ -f "$st/fail-comment" ]; then echo "HTTP 502" >&2; exit 1; fi
    { flag --body "$@"; printf '\\n---\\n'; } >> "$i/comments"; echo comment >> "$st/log";;
  *) echo "stub gh: unexpected $*" >&2; exit 2;;
esac
`

interface Alert { key: string; text: string }

/** A check --json payload: `pending` updates, the given alerts */
function payload(alerts: Alert[], pending = alerts.length > 0): string {
  const updates = pending ? [{ tool: { id: 't', name: 'T' }, lastVersion: '1.0.0', currentVersion: '2.0.0' }] : []
  const summary = pending ? '1 tool pending, oldest for 2 weeks' : 'Nothing pending'
  return JSON.stringify({
    updates, upToDate: [], baselined: [], errors: [], warnings: [],
    digest: { summary, body: `**${summary}** (as of 2026-12-02)`, alerts }
  })
}

const TS: Alert = { key: 'major:ts@7', text: '**TypeScript**: major update 6.0.3 → 7.0.1' }
const NV: Alert = { key: 'error:nv', text: '**nvchecker**: check failing — HTTP 404' }

describe('update-digest-issue.sh', () => {
  let dir: string
  let state: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'radar-digest-'))
    state = join(dir, 'state')
    mkdirSync(state)
    mkdirSync(join(dir, 'bin'))
    writeFileSync(join(dir, 'bin', 'gh'), STUB_GH, { mode: 0o755 })
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  /** Run the step; returns its exit status and the gh calls it made */
  const run = (json: string): { status: number | null; calls: string[]; stderr: string } => {
    writeFileSync(join(dir, 'radar.json'), json)
    writeFileSync(join(state, 'log'), '')
    const res = spawnSync('bash', [SCRIPT, join(dir, 'radar.json')], {
      env: { ...process.env, PATH: `${join(dir, 'bin')}:${process.env.PATH}`, GHSTATE: state },
      encoding: 'utf8'
    })
    const calls = readFileSync(join(state, 'log'), 'utf8').split('\n').filter(Boolean)
    return { status: res.status, calls, stderr: res.stderr }
  }
  const issueDir = (n: number): string => join(state, 'issues', String(n))
  const read = (n: number, file: string): string =>
    existsSync(join(issueDir(n), file)) ? readFileSync(join(issueDir(n), file), 'utf8') : ''
  const body = (n = 1): string => read(n, 'body')
  const comments = (n = 1): string[] => read(n, 'comments').split('\n---\n').filter(Boolean)
  const issueCount = (): number => (existsSync(join(state, 'issues')) ? readdirSync(join(state, 'issues')).length : 0)
  /** Every file of issue n, to prove it was left byte-identical */
  const snapshot = (n: number): Record<string, string> =>
    Object.fromEntries(readdirSync(issueDir(n)).sort().map(f => [f, read(n, f)]))
  /** An issue that exists before the run, as number `n` */
  const seed = (n: number, issue: { title: string; body: string; state?: 'open' | 'closed'; labels?: string }): void => {
    mkdirSync(issueDir(n), { recursive: true })
    writeFileSync(join(issueDir(n), 'title'), issue.title)
    writeFileSync(join(issueDir(n), 'body'), issue.body)
    writeFileSync(join(issueDir(n), 'state'), `${issue.state ?? 'open'}\n`)
    writeFileSync(join(issueDir(n), 'labels'), `${issue.labels ?? 'radar'}\n`)
  }
  const close = (n: number): void => writeFileSync(join(issueDir(n), 'state'), 'closed\n')

  const DIGEST = '📡 Radar digest'
  const PRE_08_BODY = 'Pending as of 2026-11-30\n\n<!-- radar-fingerprint: abc123 -->'
  const USERS = { title: 'Evaluate radar for the mobile repo', body: 'Labelled radar by a person.\n\nNo marker here.' }

  it('leaves the repo alone with nothing to report and no issue', () => {
    const r = run(payload([], false))
    assert.strictEqual(r.status, 0)
    assert.deepStrictEqual(r.calls, [])
    assert.strictEqual(issueCount(), 0)
  })

  it('creates the issue with every alert in the marker, without a comment', () => {
    const r = run(payload([TS, NV]))
    assert.strictEqual(r.status, 0, r.stderr)
    assert.deepStrictEqual(r.calls, ['create'])
    assert.strictEqual(read(1, 'title'), DIGEST)
    assert.ok(body().endsWith('<!-- radar-alerts: major:ts@7 error:nv -->'))
  })

  it('only edits the body when the alert set is unchanged', () => {
    run(payload([TS]))
    const r = run(payload([TS]))
    assert.strictEqual(r.status, 0, r.stderr)
    assert.deepStrictEqual(r.calls, ['edit'])
    assert.deepStrictEqual(comments(), [])
  })

  it('comments once, naming only the new alert', () => {
    run(payload([TS]))
    const r = run(payload([TS, NV]))
    assert.deepStrictEqual(r.calls, ['comment', 'edit'])
    assert.strictEqual(comments().length, 1)
    assert.ok(comments()[0].includes(NV.text))
    assert.ok(!comments()[0].includes(TS.text))
    // still active next week: no second comment
    assert.deepStrictEqual(run(payload([TS, NV])).calls, ['edit'])
  })

  it('comments every active alert once on a body from the old fingerprint action', () => {
    seed(1, { title: DIGEST, body: PRE_08_BODY })
    const r = run(payload([TS, NV]))
    assert.deepStrictEqual(r.calls, ['comment', 'edit'])
    assert.ok(comments()[0].includes(TS.text) && comments()[0].includes(NV.text))
  })

  it('refreshes an open issue to "Nothing pending" without a comment, then comments a returning alert', () => {
    run(payload([NV]))
    const clear = run(payload([], false))
    assert.deepStrictEqual(clear.calls, ['edit'])
    assert.ok(body().startsWith('**Nothing pending**'))
    assert.ok(body().endsWith('<!-- radar-alerts:  -->'))

    assert.deepStrictEqual(run(payload([NV])).calls, ['comment', 'edit'])
  })

  it('keeps an alert whose comment failed, and comments it on the next run', () => {
    run(payload([TS]))
    writeFileSync(join(state, 'fail-comment'), '')
    const failed = run(payload([TS, NV]))
    assert.notStrictEqual(failed.status, 0)
    assert.ok(!body().includes('error:nv'), 'the key must not be recorded as reported')

    rmSync(join(state, 'fail-comment'))
    const retry = run(payload([TS, NV]))
    assert.deepStrictEqual(retry.calls, ['comment', 'edit'])
    assert.ok(comments()[0].includes(NV.text))
  })

  it('reads the last marker, not a look-alike in external text above it', () => {
    run(payload([TS]))
    const forged: Alert = { key: 'error:web', text: 'page says <!-- radar-alerts: error:nv -->' }
    const json = JSON.parse(payload([TS, NV]))
    json.digest.body += '\n- web: <!-- radar-alerts: major:ts@7 error:nv -->'
    writeFileSync(join(issueDir(1), 'body'), `${json.digest.body}\n\n<!-- radar-alerts: major:ts@7 -->`)
    const r = run(JSON.stringify({ ...json, digest: { ...json.digest, alerts: [TS, NV, forged] } }))
    assert.deepStrictEqual(r.calls, ['comment', 'edit'])
    assert.ok(comments()[0].includes(NV.text), 'nvchecker is new against the real marker')
  })

  it('leaves a closed issue closed with nothing to report, and reopens it when there is', () => {
    run(payload([TS]))
    close(1)
    assert.deepStrictEqual(run(payload([], false)).calls, [])
    assert.deepStrictEqual(run(payload([TS])).calls, ['reopen', 'edit'])
  })

  describe('the radar label', () => {
    const label = (file: string): string => readFileSync(join(state, 'labels', 'radar', file), 'utf8')

    it('creates it when the repo has none', () => {
      const r = run(payload([TS]))
      assert.strictEqual(r.status, 0, r.stderr)
      assert.deepStrictEqual([label('color'), label('description')], ['1D76DB', 'radar ecosystem updates'])
    })

    it('leaves the colour and description of an existing one as the user set them', () => {
      mkdirSync(join(state, 'labels', 'radar'), { recursive: true })
      writeFileSync(join(state, 'labels', 'radar', 'color'), 'FF00AA')
      writeFileSync(join(state, 'labels', 'radar', 'description'), 'Our own triage label')
      const r = run(payload([TS]))
      assert.strictEqual(r.status, 0, r.stderr)
      assert.deepStrictEqual(r.calls, ['create'], 'the digest is still filed')
      assert.deepStrictEqual([label('color'), label('description')], ['FF00AA', 'Our own triage label'])
      // and on the next week's run too
      assert.strictEqual(run(payload([TS, NV])).status, 0)
      assert.strictEqual(label('color'), 'FF00AA')
    })

    it('stops the run on any other label failure, before touching an issue', () => {
      writeFileSync(join(state, 'fail-label'), '')
      const r = run(payload([TS]))
      assert.notStrictEqual(r.status, 0)
      assert.match(r.stderr, /HTTP 403/)
      assert.deepStrictEqual(r.calls, [])
      assert.strictEqual(issueCount(), 0)
    })
  })

  describe('only ever touches an issue radar created', () => {
    it('creates its own digest next to a labelled issue of the user, which stays byte-identical', () => {
      seed(1, USERS)
      const before = snapshot(1)
      assert.deepStrictEqual(run(payload([], false)).calls, [], 'nothing to report: not even a refresh')

      const r = run(payload([TS]))
      assert.strictEqual(r.status, 0, r.stderr)
      assert.deepStrictEqual(r.calls, ['create'])
      assert.strictEqual(read(2, 'title'), DIGEST)
      assert.deepStrictEqual(snapshot(1), before)
    })

    it('never reopens a closed labelled issue of the user', () => {
      seed(1, { ...USERS, state: 'closed' })
      const before = snapshot(1)
      assert.deepStrictEqual(run(payload([TS])).calls, ['create'])
      assert.deepStrictEqual(snapshot(1), before)
    })

    it('ignores a marker quoted inside a user issue, above its own last line', () => {
      seed(1, { title: 'Digest looks off', body: 'It shows:\n\n<!-- radar-alerts: major:ts@7 -->\n\nWhy?' })
      const before = snapshot(1)
      assert.deepStrictEqual(run(payload([TS])).calls, ['create'])
      assert.deepStrictEqual(snapshot(1), before)
    })

    it('still recognises a pre-0.8 digest past a newer labelled user issue, so upgrading opens no second one', () => {
      seed(1, { title: DIGEST, body: PRE_08_BODY })
      seed(2, USERS)
      const users = snapshot(2)
      const r = run(payload([TS]))
      assert.deepStrictEqual(r.calls, ['comment', 'edit'])
      assert.ok(body(1).endsWith('<!-- radar-alerts: major:ts@7 -->'))
      assert.strictEqual(issueCount(), 2)
      assert.deepStrictEqual(snapshot(2), users)
    })

    it('reopens a closed pre-0.8 digest rather than opening a second one', () => {
      seed(1, { title: DIGEST, body: PRE_08_BODY, state: 'closed' })
      assert.deepStrictEqual(run(payload([TS])).calls, ['reopen', 'comment', 'edit'])
      assert.strictEqual(issueCount(), 1)
    })

    it('keeps a digest whose title the user renamed, by its body marker', () => {
      run(payload([TS]))
      writeFileSync(join(issueDir(1), 'title'), 'Dependency watch')
      assert.deepStrictEqual(run(payload([TS, NV])).calls, ['comment', 'edit'])
      assert.strictEqual(issueCount(), 1)
      assert.strictEqual(read(1, 'title'), 'Dependency watch')
    })

    it('keeps a renamed pre-0.8 digest, by its fingerprint marker', () => {
      seed(1, { title: 'Dependency watch', body: PRE_08_BODY })
      assert.deepStrictEqual(run(payload([TS])).calls, ['comment', 'edit'])
      assert.strictEqual(issueCount(), 1)
    })

    it('keeps a digest whose marker is followed by CRLF and trailing whitespace', () => {
      seed(1, { title: 'Dependency watch', body: 'Edited on the web\r\n\r\n<!-- radar-alerts: major:ts@7 -->\r\n  \r\n' })
      assert.deepStrictEqual(run(payload([TS])).calls, ['edit'])
      assert.strictEqual(issueCount(), 1)
    })

    it('keeps a digest whose marker was lost, by its exact title', () => {
      seed(1, { title: DIGEST, body: 'Body rewritten by hand.' })
      assert.deepStrictEqual(run(payload([TS])).calls, ['comment', 'edit'])
      assert.strictEqual(issueCount(), 1)
    })
  })
})
