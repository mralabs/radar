/**
 * Digest issue lifecycle — runs action/update-digest-issue.sh against a stub
 * gh on PATH. Nothing reaches GitHub; the stub keeps the issue in files.
 */

import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync, mkdirSync, renameSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), '..', 'action', 'update-digest-issue.sh')

// State: open | closed (issue number), body, comments (--- separated), log
const STUB_GH = `#!/usr/bin/env bash
st=$GHSTATE
body() { while [ $# -gt 0 ]; do [ "$1" = --body ] && { printf '%s' "$2"; return; }; shift; done; }
case "$1 $2" in
  "issue list")
    if [[ " $* " == *" --state open "* ]]; then f=open; else f=closed; fi
    [ -f "$st/$f" ] && cat "$st/$f"; exit 0;;
  "label create") exit 0;;
  "issue reopen") mv "$st/closed" "$st/open"; echo reopen >> "$st/log";;
  "issue create") echo 1 > "$st/open"; body "$@" > "$st/body"; echo create >> "$st/log";;
  "issue view") cat "$st/body";;
  "issue edit") body "$@" > "$st/body"; echo edit >> "$st/log";;
  "issue comment")
    if [ -f "$st/fail-comment" ]; then echo "HTTP 502" >&2; exit 1; fi
    { body "$@"; printf '\\n---\\n'; } >> "$st/comments"; echo comment >> "$st/log";;
  *) echo "stub gh: unexpected $*" >&2; exit 2;;
esac
`

interface Alert { key: string; text: string }

/** A check --json payload: `pending` updates, the given alerts */
function payload(alerts: Alert[], pending = alerts.length > 0): string {
  const updates = pending ? [{ tool: { id: 't', name: 'T' }, lastVersion: '1.0.0', currentVersion: '2.0.0' }] : []
  const summary = pending ? '1 tool pending, oldest for 2 weeks' : 'Nothing pending'
  return JSON.stringify({
    updates, upToDate: [], baselined: [], errors: [],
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
  const read = (name: string): string => (existsSync(join(state, name)) ? readFileSync(join(state, name), 'utf8') : '')
  const comments = (): string[] => read('comments').split('\n---\n').filter(Boolean)

  it('leaves the repo alone with nothing to report and no issue', () => {
    const r = run(payload([], false))
    assert.strictEqual(r.status, 0)
    assert.deepStrictEqual(r.calls, [])
    assert.strictEqual(read('open'), '')
  })

  it('creates the issue with every alert in the marker, without a comment', () => {
    const r = run(payload([TS, NV]))
    assert.strictEqual(r.status, 0, r.stderr)
    assert.deepStrictEqual(r.calls, ['create'])
    assert.ok(read('body').endsWith('<!-- radar-alerts: major:ts@7 error:nv -->'))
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
    writeFileSync(join(state, 'open'), '1')
    writeFileSync(join(state, 'body'), 'Pending as of 2026-11-30\n\n<!-- radar-fingerprint: abc123 -->')
    const r = run(payload([TS, NV]))
    assert.deepStrictEqual(r.calls, ['comment', 'edit'])
    assert.ok(comments()[0].includes(TS.text) && comments()[0].includes(NV.text))
  })

  it('refreshes an open issue to "Nothing pending" without a comment, then comments a returning alert', () => {
    run(payload([NV]))
    const clear = run(payload([], false))
    assert.deepStrictEqual(clear.calls, ['edit'])
    assert.ok(read('body').startsWith('**Nothing pending**'))
    assert.ok(read('body').endsWith('<!-- radar-alerts:  -->'))

    assert.deepStrictEqual(run(payload([NV])).calls, ['comment', 'edit'])
  })

  it('keeps an alert whose comment failed, and comments it on the next run', () => {
    run(payload([TS]))
    writeFileSync(join(state, 'fail-comment'), '')
    const failed = run(payload([TS, NV]))
    assert.notStrictEqual(failed.status, 0)
    assert.ok(!read('body').includes('error:nv'), 'the key must not be recorded as reported')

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
    writeFileSync(join(state, 'body'), `${json.digest.body}\n\n<!-- radar-alerts: major:ts@7 -->`)
    const r = run(JSON.stringify({ ...json, digest: { ...json.digest, alerts: [TS, NV, forged] } }))
    assert.deepStrictEqual(r.calls, ['comment', 'edit'])
    assert.ok(comments()[0].includes(NV.text), 'nvchecker is new against the real marker')
  })

  it('leaves a closed issue closed with nothing to report, and reopens it when there is', () => {
    run(payload([TS]))
    renameSync(join(state, 'open'), join(state, 'closed'))
    assert.deepStrictEqual(run(payload([], false)).calls, [])
    assert.deepStrictEqual(run(payload([TS])).calls, ['reopen', 'edit'])
  })
})
