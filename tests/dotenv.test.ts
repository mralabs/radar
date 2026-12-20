/**
 * radar never reads the consuming repo's `.env`. A token there would be a
 * token read from a file (AGENTS.md: never), and every other secret in it
 * would reach radar's process and the git children it spawns
 * (docs/decisions.md, "No `.env` loading").
 *
 * Runs the real CLI from a throwaway repo whose `.env` sets GITHUB_TOKEN and
 * an unrelated key, with both unset in the environment and a fake gh on PATH,
 * then reads what the process held when it called the API.
 */

import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const CLI = join(ROOT, 'skills', 'radar', 'scripts', 'radar.js')
const PROBE = join(ROOT, 'tests', 'fixtures', 'env-probe.ts')

/** Answers `gh auth token --hostname github.com` the way a logged-in gh does */
const STUB_GH = '#!/bin/sh\necho gh-login-token\n'

const DOTENV_KEY = 'RADAR_DOTENV_SECRET'

let cwd: string

/** `rate-limit` from cwd, with `env` on top of a process env stripped of tokens */
function rateLimit(env: Record<string, string> = {}): { status: number | null; stderr: string; probe: { authorization: string | null; env: Record<string, string | null> } } {
  const base: Record<string, string | undefined> = { ...process.env }
  delete base.GITHUB_TOKEN
  delete base.GH_TOKEN
  delete base[DOTENV_KEY]
  const res = spawnSync(process.execPath, ['--import', PROBE, CLI, 'rate-limit'], {
    cwd,
    encoding: 'utf8',
    env: {
      ...base,
      PATH: `${join(cwd, 'bin')}:${process.env.PATH}`,
      RADAR_PROBE_LOG: join(cwd, 'probe.json'),
      RADAR_PROBE_KEYS: `GITHUB_TOKEN,${DOTENV_KEY}`,
      ...env
    }
  })
  const log = join(cwd, 'probe.json')
  // no probe file means the CLI never reached its API call; its stderr says why
  assert.ok(existsSync(log), `the CLI made no API call (exit ${res.status}):\n${res.stderr}`)
  return { status: res.status, stderr: res.stderr, probe: JSON.parse(readFileSync(log, 'utf8')) }
}

describe('a .env file in the consuming repo', () => {
  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), 'radar-dotenv-'))
    mkdirSync(join(cwd, 'bin'))
    writeFileSync(join(cwd, 'bin', 'gh'), STUB_GH, { mode: 0o755 })
    writeFileSync(join(cwd, '.env'), `GITHUB_TOKEN=dotenv-token\n${DOTENV_KEY}="hunter2"\n`)
  })
  afterEach(() => { rmSync(cwd, { recursive: true, force: true }) })

  it('does not supply the token: resolution falls through to gh', () => {
    const { status, stderr, probe } = rateLimit()
    assert.equal(status, 0, stderr)
    assert.equal(probe.authorization, 'Bearer gh-login-token')
  })

  it('puts none of its keys into the process environment', () => {
    const { status, stderr, probe } = rateLimit()
    assert.equal(status, 0, stderr)
    assert.deepEqual(probe.env, { GITHUB_TOKEN: null, [DOTENV_KEY]: null })
  })

  it('leaves an exported GITHUB_TOKEN in charge', () => {
    const { status, stderr, probe } = rateLimit({ GITHUB_TOKEN: 'exported-token' })
    assert.equal(status, 0, stderr)
    assert.equal(probe.authorization, 'Bearer exported-token')
  })
})
