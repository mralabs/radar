/**
 * History Tests
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { formatVersion, classifyChange, getPendingSince } from '../skills/radar/scripts/core/history.ts'
import type { VersionData } from '../skills/radar/scripts/core/types.ts'

describe('formatVersion', () => {
  it('prefixes a bare dotted version with v', () => {
    assert.strictEqual(formatVersion('2.1.334'), 'v2.1.334')
    assert.strictEqual(formatVersion('2.22'), 'v2.22')
    assert.strictEqual(formatVersion('7.1.0-beta'), 'v7.1.0-beta')
  })

  it('leaves tag-style ids, commit anchors and prefixed versions as stored', () => {
    assert.strictEqual(formatVersion('bun-v1.4.5'), 'bun-v1.4.5')
    assert.strictEqual(formatVersion('commit-83021e2'), 'commit-83021e2')
    assert.strictEqual(formatVersion('v1.2.3'), 'v1.2.3')
    assert.strictEqual(formatVersion('2026-11-01'), '2026-11-01')
  })
})

describe('classifyChange', () => {
  it('sizes plain and v-prefixed semver', () => {
    assert.strictEqual(classifyChange('6.0.3', '7.0.1'), 'major')
    assert.strictEqual(classifyChange('v1.2.3', 'v1.3.0'), 'minor')
    assert.strictEqual(classifyChange('1.2.3', '1.2.4'), 'patch')
    assert.strictEqual(classifyChange('2.21', '2.22'), 'minor')
  })

  it('counts any higher major as major, so a skipped major is not missed', () => {
    assert.strictEqual(classifyChange('43.270.0', '45.6.0'), 'major')
  })

  it('strips a shared non-digit tag prefix', () => {
    assert.strictEqual(classifyChange('bun-v1.3.14', 'bun-v1.4.5'), 'minor')
    assert.strictEqual(classifyChange('release-2.0.0', 'release-2.0.1'), 'patch')
  })

  it('is unknown for mismatched prefixes', () => {
    assert.strictEqual(classifyChange('1.2.3', 'v2.0.0'), 'unknown')
    assert.strictEqual(classifyChange('bun-v1.3.14', 'v1.4.0'), 'unknown')
  })

  it('is unknown for commit pins, dates and bare integers', () => {
    assert.strictEqual(classifyChange('commit-38a2ff8', 'commit-83021e2'), 'unknown')
    assert.strictEqual(classifyChange('2026-10-01', '2026-11-01'), 'unknown')
    assert.strictEqual(classifyChange('41', '42'), 'unknown')
  })

  it('keeps prerelease as its own size, but a major prerelease is major', () => {
    assert.strictEqual(classifyChange('1.2.3', '1.3.0-beta.1'), 'prerelease')
    assert.strictEqual(classifyChange('1.2.3', '2.0.0-beta.1'), 'major')
  })

  it('treats a CalVer year bump as major', () => {
    assert.strictEqual(classifyChange('2025.12.1', '2026.1.0'), 'major')
    assert.strictEqual(classifyChange('2026.1.0', '2026.2.0'), 'minor')
  })

  it('is unknown for a downgrade, onto a prerelease too', () => {
    assert.strictEqual(classifyChange('2.0.0', '1.9.0'), 'unknown')
    assert.strictEqual(classifyChange('1.5.0', '1.4.0-beta'), 'unknown')
    assert.strictEqual(classifyChange('1.4.0', '1.4.0-beta'), 'unknown')
  })

  it('sizes the final release after its prerelease as patch', () => {
    assert.strictEqual(classifyChange('2.0.0-rc.1', '2.0.0'), 'patch')
    assert.strictEqual(classifyChange('2.0.0-rc.1', '2.0.0-rc.2'), 'prerelease')
  })
})

describe('getPendingSince', () => {
  const history = [
    { version: '1.2.0', date: '2026-11-20T00:00:00Z', type: 'minor' as const },
    { version: '1.1.0', date: '2026-11-01T00:00:00Z', type: 'minor' as const },
    { version: '1.0.0', date: '2026-10-01T00:00:00Z', type: 'major' as const }
  ]

  it('uses the oldest entry ahead of the anchor, exact when the source dates releases', () => {
    const data: VersionData = { lastAnalyzedVersion: '1.0.0', latestReleaseDate: '2026-11-20T00:00:00Z', history }
    assert.deepStrictEqual(getPendingSince(data, '1.3.0', '2026-11-30T00:00:00Z'), {
      date: '2026-11-01T00:00:00Z',
      exact: true
    })
  })

  it('is a lower bound when the source gives no release dates (web, tag-only)', () => {
    const data: VersionData = { lastAnalyzedVersion: '1.0.0', latestReleaseDate: null, history }
    assert.deepStrictEqual(getPendingSince(data, '1.2.0', null), { date: '2026-11-01T00:00:00Z', exact: false })
  })

  it('falls back to a lower bound from the current release when the anchor is not in history', () => {
    const data: VersionData = { lastAnalyzedVersion: '0.9.0', latestReleaseDate: '2026-11-20T00:00:00Z', history }
    assert.deepStrictEqual(getPendingSince(data, '1.3.0', '2026-11-30T00:00:00Z'), {
      date: '2026-11-30T00:00:00Z',
      exact: false
    })
    // no publishedAt this run: the current version's committed history entry
    assert.deepStrictEqual(getPendingSince(data, '1.2.0', null), { date: '2026-11-20T00:00:00Z', exact: false })
  })

  it('falls back when nothing in history is ahead of the anchor', () => {
    const data: VersionData = { lastAnalyzedVersion: '1.2.0', latestReleaseDate: '2026-11-20T00:00:00Z', history }
    assert.deepStrictEqual(getPendingSince(data, '1.3.0', '2026-11-30T00:00:00Z'), {
      date: '2026-11-30T00:00:00Z',
      exact: false
    })
  })

  it('is unknown for a version first seen without a release date', () => {
    const data: VersionData = { lastAnalyzedVersion: '1.2.0', latestReleaseDate: null, history }
    assert.strictEqual(getPendingSince(data, '1.3.0', null), null)
  })
})
