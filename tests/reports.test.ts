/**
 * Reports Tests
 */

import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { checkUpdates, listTools, getChangelog, sliceChangelogSince } from '../skills/radar/scripts/core/reports.ts'
import { buildDigest } from '../skills/radar/scripts/core/digest.ts'
import type { Registry, Versions, Tool, CheckResult, VersionResult } from '../skills/radar/scripts/core/types.ts'

describe('listTools', () => {
  const registry: Registry = {
    version: '1.0.0',
    categories: {
      official: { name: 'Official Tools' },
      community: { name: 'Community Tools' }
    },
    tools: [
      { id: 'tool-a', name: 'Tool A', category: 'official', type: 'github', source: 'a/b', url: null, status: 'active' },
      { id: 'tool-b', name: 'Tool B', category: 'official', type: 'npm', source: 'pkg-b', url: null, status: 'active' },
      { id: 'tool-c', name: 'Tool C', category: 'community', type: 'pypi', source: 'pkg-c', url: null, status: 'active' }
    ]
  }

  const versions: Versions = {
    lastChecked: '2024-01-01T00:00:00.000Z',
    tools: {
      'tool-a': {
        currentVersion: '2.0.0',
        lastAnalyzedVersion: '1.0.0',
        latestReleaseDate: '2024-01-15'
      },
      'tool-b': {
        currentVersion: '1.0.0',
        lastAnalyzedVersion: '1.0.0',
        latestReleaseDate: '2023-01-01' // Old, stale
      },
      'tool-c': {
        currentVersion: '3.0.0',
        lastAnalyzedVersion: '3.0.0'
      }
    }
  }

  it('should return grouped tools', () => {
    const result = listTools(registry, versions)

    assert.strictEqual(result.totalTools, 3)
    assert.strictEqual(result.groups.length, 2)
  })

  it('should include category names', () => {
    const result = listTools(registry, versions)
    const officialGroup = result.groups.find(g => g.category === 'official')

    assert.strictEqual(officialGroup?.categoryName, 'Official Tools')
  })

  it('should detect tools with updates', () => {
    const result = listTools(registry, versions)
    const items = result.groups.flatMap(g => g.tools)
    const toolA = items.find(i => i.tool.id === 'tool-a')

    assert.strictEqual(toolA?.hasUpdate, true)
    assert.strictEqual(toolA?.currentVersion, '2.0.0')
    assert.strictEqual(toolA?.lastAnalyzedVersion, '1.0.0')
  })

  it('should detect stale tools', () => {
    const result = listTools(registry, versions)
    const items = result.groups.flatMap(g => g.tools)
    const toolB = items.find(i => i.tool.id === 'tool-b')

    assert.strictEqual(toolB?.isStale, true)
    assert.ok(result.staleCount > 0)
  })

  it('should filter by category', () => {
    const result = listTools(registry, versions, { category: 'official' })

    assert.strictEqual(result.totalTools, 2)
    assert.strictEqual(result.groups.length, 1)
    assert.strictEqual(result.groups[0].category, 'official')
  })

  it('should filter by hasUpdates', () => {
    const result = listTools(registry, versions, { hasUpdates: true })

    assert.strictEqual(result.totalTools, 1)
    assert.strictEqual(result.groups.flatMap(g => g.tools)[0].tool.id, 'tool-a')
  })
})

describe('sliceChangelogSince', () => {
  const CHANGELOG = [
    '# Changelog',
    '',
    'All notable changes.',
    '',
    '## [2.1.0] - 2026-06-01',
    '- feat: two-one',
    '',
    '## [2.0.0] - 2026-05-01',
    '- breaking: two-oh',
    '',
    '## [1.9.0] - 2026-04-01',
    '- fix: one-nine',
    ''
  ].join('\n')

  it('slices everything newer than the anchor version', () => {
    const slice = sliceChangelogSince(CHANGELOG, '2.0.0')

    assert.strictEqual(slice?.anchorFound, true)
    assert.strictEqual(slice?.sections, 1)
    assert.ok(slice?.markdown.includes('two-one'))
    assert.strictEqual(slice?.markdown.includes('two-oh'), false)
  })

  it('matches v-prefixed anchors against unprefixed headings', () => {
    const slice = sliceChangelogSince(CHANGELOG, 'v1.9.0')

    assert.strictEqual(slice?.anchorFound, true)
    assert.strictEqual(slice?.sections, 2)
  })

  it('drops the preamble above the first version heading', () => {
    const slice = sliceChangelogSince(CHANGELOG, '2.0.0')
    assert.strictEqual(slice?.markdown.includes('All notable changes'), false)
  })

  it('reports anchorFound=false and caps sections when the anchor is missing', () => {
    const slice = sliceChangelogSince(CHANGELOG, '0.5.0', 2)

    assert.strictEqual(slice?.anchorFound, false)
    assert.strictEqual(slice?.sections, 2)
    assert.strictEqual(slice?.markdown.includes('one-nine'), false)
  })

  it('anchor at the top yields zero new sections', () => {
    const slice = sliceChangelogSince(CHANGELOG, '2.1.0')
    assert.strictEqual(slice?.sections, 0)
    assert.strictEqual(slice?.markdown, '')
  })

  it('returns null when no version headings exist', () => {
    assert.strictEqual(sliceChangelogSince('# Notes\n\njust prose\n', '1.0.0'), null)
  })

  it('ignores non-version headings like "### Changed"', () => {
    const kac = '## [1.1.0] - 2026-01-01\n### Changed\n- stuff\n## [1.0.0] - 2025-12-01\n- init\n'
    const slice = sliceChangelogSince(kac, '1.0.0')

    assert.strictEqual(slice?.sections, 1)
    assert.ok(slice?.markdown.includes('### Changed'))
  })

  it('handles oldest-first (appended) changelogs', () => {
    const asc = '## 1.0.0\n- old\n## 2.0.0\n- mid\n## 3.0.0\n- new\n'
    const slice = sliceChangelogSince(asc, '2.0.0')

    assert.strictEqual(slice?.anchorFound, true)
    assert.strictEqual(slice?.sections, 1)
    assert.ok(slice?.markdown.includes('- new'))
    assert.strictEqual(slice?.markdown.includes('- mid'), false)
    assert.strictEqual(slice?.markdown.includes('- old'), false)
  })

  it('oldest-first without anchor returns the newest sections, flagged truncated', () => {
    const asc = '## 1.0.0\n- old\n## 2.0.0\n- mid\n## 3.0.0\n- new\n'
    const slice = sliceChangelogSince(asc, null, 2)

    assert.ok(slice?.markdown.includes('- new'))
    assert.ok(slice?.markdown.includes('- mid'))
    assert.strictEqual(slice?.markdown.includes('- old'), false)
    assert.strictEqual(slice?.truncated, true)
  })

  it('handles plain "## 1.2.3 (date)" heading style', () => {
    const log = '## 2.0.0 (2026-02-02)\n- new\n## 1.0.0 (2026-01-01)\n- old\n'
    const slice = sliceChangelogSince(log, '1.0.0')

    assert.strictEqual(slice?.anchorFound, true)
    assert.ok(slice?.markdown.includes('- new'))
    assert.strictEqual(slice?.markdown.includes('- old'), false)
  })
})

describe('getChangelog — changelog file fallback', () => {
  const realFetch = globalThis.fetch

  afterEach(() => {
    globalThis.fetch = realFetch
  })

  const registry: Registry = {
    version: '1.0.0',
    categories: { deps: { name: 'Deps' } },
    tools: [
      { id: 'lib', name: 'Lib', category: 'deps', type: 'github', source: 'o/r', url: null, status: 'active' }
    ]
  }

  const versions: Versions = {
    lastChecked: null,
    tools: { lib: { currentVersion: '2.0.0', lastAnalyzedVersion: '1.0.0' } }
  }

  it('serves CHANGELOG.md when the repo has no releases', async () => {
    const changelog = '## 2.0.0\n- new stuff\n## 1.0.0\n- old stuff\n'
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input)
      if (url.includes('/releases')) return Response.json([])
      if (url.includes('/contents/CHANGELOG.md')) {
        return Response.json({
          content: Buffer.from(changelog).toString('base64'),
          encoding: 'base64'
        })
      }
      return new Response('not found', { status: 404 })
    }) as typeof fetch

    const result = await getChangelog(registry, 'lib', versions)

    assert.strictEqual(result?.type, 'changelog-file')
    assert.strictEqual(result?.path, 'CHANGELOG.md')
    assert.ok(result?.markdown?.includes('new stuff'))
    assert.strictEqual(result?.markdown?.includes('old stuff'), false)
    assert.strictEqual(result?.warning, undefined)
  })

  it('warns when the anchor is missing from the changelog file', async () => {
    const changelog = '## 2.0.0\n- new\n## 1.5.0\n- mid\n'
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input)
      if (url.includes('/releases')) return Response.json([])
      if (url.includes('/contents/CHANGELOG.md')) {
        return Response.json({
          content: Buffer.from(changelog).toString('base64'),
          encoding: 'base64'
        })
      }
      return new Response('not found', { status: 404 })
    }) as typeof fetch

    const result = await getChangelog(registry, 'lib', versions)

    assert.strictEqual(result?.type, 'changelog-file')
    assert.ok(result?.warning?.includes('may be incomplete'))
  })

  it('flags the monorepo risk when the changelog comes via a package bridge', async () => {
    const npmRegistry: Registry = {
      version: '1.0.0',
      categories: { deps: { name: 'Deps' } },
      tools: [
        { id: 'pkg', name: 'Pkg', category: 'deps', type: 'npm', source: 'left-pad', url: null, status: 'active' }
      ]
    }
    const npmVersions: Versions = {
      lastChecked: null,
      tools: { pkg: { currentVersion: '2.0.0', lastAnalyzedVersion: '1.0.0' } }
    }
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input)
      if (url.includes('registry.npmjs.org/left-pad')) {
        return Response.json({ repository: { url: 'https://github.com/o/mono' } })
      }
      if (url.includes('/releases')) return Response.json([])
      if (url.includes('/contents/CHANGELOG.md')) {
        return Response.json({
          content: Buffer.from('## 2.0.0\n- new\n## 1.0.0\n- old\n').toString('base64'),
          encoding: 'base64'
        })
      }
      return new Response('not found', { status: 404 })
    }) as typeof fetch

    const result = await getChangelog(npmRegistry, 'pkg', npmVersions)

    assert.strictEqual(result?.type, 'changelog-file')
    assert.ok(result?.warning?.includes('monorepo'))
  })

  it('falls through to commits when no changelog file exists', async () => {
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input)
      if (url.includes('/releases')) return Response.json([])
      if (url.includes('/contents/')) return new Response('not found', { status: 404 })
      if (url.includes('/compare/')) {
        return Response.json({
          total_commits: 1,
          commits: [{ sha: 'abc1234', commit: { author: { date: '2026-01-01' }, message: 'fix' } }]
        })
      }
      return new Response('not found', { status: 404 })
    }) as typeof fetch

    const result = await getChangelog(registry, 'lib', versions)

    assert.strictEqual(result?.type, 'commits')
    assert.strictEqual(result?.commits?.length, 1)
  })
})

describe('getChangelog — range warnings', () => {
  const realFetch = globalThis.fetch

  afterEach(() => {
    globalThis.fetch = realFetch
  })

  const registry: Registry = {
    version: '1.0.0',
    categories: { deps: { name: 'Deps' } },
    tools: [
      { id: 'lib', name: 'Lib', category: 'deps', type: 'github', source: 'o/r', url: null, status: 'active' }
    ]
  }

  const versionsAt = (anchor: string): Versions => ({
    lastChecked: null,
    tools: { lib: { currentVersion: 'commit-fffffff', lastAnalyzedVersion: anchor } }
  })

  const commit = (sha: string) => ({ sha, commit: { author: { date: '2026-11-04' }, message: `change ${sha}` } })

  interface Stub {
    releases?: unknown[]
    compare?: (page: number) => unknown
    recent?: unknown[]
  }

  // No changelog file anywhere: these cases are about the release and
  // commit paths, so the file fallback must always miss.
  const stub = ({ releases = [], compare, recent }: Stub) => {
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input)
      if (url.includes('/releases')) return Response.json(releases)
      if (url.includes('/compare/') && compare) {
        const page = Number(new URL(url).searchParams.get('page'))
        return Response.json(compare(page))
      }
      if (url.includes('/commits?') && recent) return Response.json(recent)
      return new Response('not found', { status: 404 })
    }) as typeof fetch
  }

  it('gives no warning when a repo without releases resolves its anchor by compare', async () => {
    // The Agent Skills spec / nvchecker shape: no GitHub releases at all,
    // and the compare API returns the exact range since the anchor
    stub({ compare: () => ({ total_commits: 2, commits: [commit('aaaaaaa'), commit('bbbbbbb')] }) })

    const result = await getChangelog(registry, 'lib', versionsAt('commit-38a2ff8'))

    assert.strictEqual(result?.type, 'commits')
    assert.strictEqual(result?.commits?.length, 2)
    assert.strictEqual(result?.warning, undefined)
  })

  it('gives no warning when the resolved anchor is HEAD and nothing came after it', async () => {
    stub({ compare: () => ({ total_commits: 0, commits: [] }) })

    const result = await getChangelog(registry, 'lib', versionsAt('commit-38a2ff8'))

    assert.deepStrictEqual(result?.releases, [])
    assert.strictEqual(result?.warning, undefined)
  })

  it('still warns when releases exist but none matches the anchor', async () => {
    stub({ releases: [{ tag_name: 'v3.0.0', name: 'v3.0.0', body: 'x', published_at: '2026-11-01T00:00:00Z' }] })

    const result = await getChangelog(registry, 'lib', versionsAt('1.0.0'))

    assert.strictEqual(result?.type, 'releases')
    assert.ok(result?.warning?.includes('not found among o/r release tags'))
    assert.ok(result?.warning?.includes('may be incomplete'))
  })

  it('still warns when the compare range exceeds the commit fetch limit', async () => {
    const page = (n: number) =>
      Array.from({ length: 100 }, (_, i) => commit(`p${n}c${String(i).padStart(3, '0')}`))
    stub({ compare: (n: number) => ({ total_commits: 450, commits: page(n) }) })

    const result = await getChangelog(registry, 'lib', versionsAt('commit-38a2ff8'))

    assert.strictEqual(result?.type, 'commits')
    assert.strictEqual(result?.commits?.length, 300)
    assert.ok(result?.warning?.includes('Showing 300 of 450 commits'))
    assert.strictEqual(result?.warning?.includes('release tags'), false)
  })

  it('still warns when the anchor is unresolvable and only a commit window is shown', async () => {
    stub({ recent: [commit('ccccccc')] })

    const result = await getChangelog(registry, 'lib', versionsAt('commit-0000000'))

    assert.strictEqual(result?.type, 'commits')
    assert.ok(result?.warning?.includes('not resolvable'))
    assert.ok(result?.warning?.includes('may be incomplete'))
    assert.strictEqual(result?.warning?.includes('release tags'), false)
  })

  it('warns instead of looking complete when nothing at all could be read', async () => {
    stub({})

    const result = await getChangelog(registry, 'lib', versionsAt('commit-0000000'))

    assert.deepStrictEqual(result?.releases, [])
    assert.ok(result?.warning?.includes('does not mean nothing changed'))
  })
})

describe('web tool source shape', () => {
  const realFetch = globalThis.fetch

  afterEach(() => {
    globalThis.fetch = realFetch
  })

  const makeRegistry = (tool: Record<string, unknown>): Registry => ({
    version: '1.0.0',
    categories: { official: { name: 'Official' } },
    tools: [tool as unknown as Registry['tools'][number]]
  })

  it('reports a pattern written beside source instead of dropping it', async () => {
    // The guard runs before any fetch — a stub that throws proves it.
    globalThis.fetch = (async () => {
      throw new Error('the misplaced-pattern guard must short-circuit before fetching')
    }) as typeof fetch

    const registry = makeRegistry({
      id: 'xirp',
      name: 'Xirp',
      category: 'official',
      type: 'web',
      source: 'https://example.test/changelog.md',
      pattern: '<Update label="v(\\d+\\.\\d+\\.\\d+)"',
      url: null,
      status: 'active'
    })
    const versions: Versions = { lastChecked: null, tools: {} }

    const result = await checkUpdates(registry, versions, {})

    assert.strictEqual(result.errors.length, 1)
    assert.ok(result.errors[0].error.includes('belongs inside "source"'))
    assert.strictEqual(result.baselined.length, 0)
  })

  it('accepts a stray sibling when source.pattern is the one in effect', async () => {
    // The misplaced key changes nothing here — refusing would break a
    // working entry every week over a leftover field.
    globalThis.fetch = (async () =>
      new Response('<Update label="v0.22.0">', {
        status: 200,
        headers: { 'Content-Type': 'text/markdown' }
      })) as typeof fetch

    const registry = makeRegistry({
      id: 'xirp',
      name: 'Xirp',
      category: 'official',
      type: 'web',
      source: {
        url: 'https://example.test/changelog.md',
        pattern: '<Update label="v(\\d+\\.\\d+\\.\\d+)"'
      },
      pattern: '<leftover>',
      url: null,
      status: 'active'
    })
    const versions: Versions = { lastChecked: null, tools: {} }

    const result = await checkUpdates(registry, versions, {})

    assert.strictEqual(result.errors.length, 0)
    assert.strictEqual(result.baselined[0].version, '0.22.0')
  })
})

describe('checkUpdates baseline lifecycle', () => {
  const makeRegistry = (): Registry => ({
    version: '1.0.0',
    categories: { official: { name: 'Official' } },
    tools: [
      { id: 'tool-x', name: 'Tool X', category: 'official', type: 'github', source: 'x/y', url: null, status: 'active' }
    ]
  })

  const fetcherReturning = (version: string) => async () => ({
    version,
    publishedAt: '2026-01-01',
    error: null
  })

  it('first check records baseline as NEW, not up-to-date', async () => {
    const versions: Versions = { lastChecked: null, tools: {} }

    const result = await checkUpdates(makeRegistry(), versions, {}, undefined, fetcherReturning('1.0.0'))

    assert.strictEqual(result.baselined.length, 1)
    assert.strictEqual(result.baselined[0].version, '1.0.0')
    assert.strictEqual(result.updates.length, 0)
    assert.strictEqual(result.upToDate.length, 0)
    assert.strictEqual(versions.tools['tool-x'].lastAnalyzedVersion, '1.0.0')
  })

  it('same version after baseline is up-to-date', async () => {
    const versions: Versions = { lastChecked: null, tools: {} }
    const registry = makeRegistry()

    await checkUpdates(registry, versions, {}, undefined, fetcherReturning('1.0.0'))
    const second = await checkUpdates(registry, versions, {}, undefined, fetcherReturning('1.0.0'))

    assert.strictEqual(second.baselined.length, 0)
    assert.strictEqual(second.updates.length, 0)
    assert.strictEqual(second.upToDate.length, 1)
  })

  it('new version after baseline fires UPDATE (the P0 deadlock)', async () => {
    const versions: Versions = { lastChecked: null, tools: {} }
    const registry = makeRegistry()

    await checkUpdates(registry, versions, {}, undefined, fetcherReturning('1.0.0'))
    const second = await checkUpdates(registry, versions, {}, undefined, fetcherReturning('2.0.0'))

    assert.strictEqual(second.updates.length, 1)
    assert.strictEqual(second.updates[0].lastVersion, '1.0.0')
    assert.strictEqual(second.updates[0].currentVersion, '2.0.0')
  })

  it('failed fetch preserves last-known state and reports an error', async () => {
    const versions: Versions = { lastChecked: null, tools: {} }
    const registry = makeRegistry()

    await checkUpdates(registry, versions, {}, undefined, fetcherReturning('1.0.0'))
    const failing = async () => ({ version: null, publishedAt: null, error: 'rate limited' })
    const second = await checkUpdates(registry, versions, {}, undefined, failing)

    assert.strictEqual(second.errors.length, 1)
    assert.strictEqual(versions.tools['tool-x'].currentVersion, '1.0.0')
    assert.strictEqual(versions.tools['tool-x'].lastAnalyzedVersion, '1.0.0')
  })
})

describe('checkUpdates change size and pending-since', () => {
  const tool = (id: string, type: Tool['type'] = 'github'): Tool => ({
    id, name: id, category: 'official', type, source: 'x/y', url: null, status: 'active'
  })

  it('classifies against the analyzed anchor and dates from the state as loaded', async () => {
    const registry: Registry = { version: '1.0.0', categories: {}, tools: [tool('ts')] }
    const versions: Versions = {
      lastChecked: null,
      tools: {
        ts: {
          lastAnalyzedVersion: '6.0.3',
          latestReleaseDate: '2026-09-01T00:00:00Z',
          history: [
            { version: '7.0.0', date: '2026-09-01T00:00:00Z', type: 'major' },
            { version: '6.0.3', date: '2026-06-01T00:00:00Z', type: 'patch' }
          ]
        }
      }
    }
    const fetcher = async (): Promise<VersionResult> => ({ version: '7.0.1', publishedAt: '2026-11-01T00:00:00Z', error: null })

    const result = await checkUpdates(registry, versions, {}, undefined, fetcher)

    assert.strictEqual(result.updates.length, 1)
    assert.strictEqual(result.updates[0].change, 'major')
    // 7.0.0 came first after the anchor — not this run's freshly appended 7.0.1
    assert.deepStrictEqual(result.updates[0].pendingSince, { date: '2026-09-01T00:00:00Z', exact: true })
  })

  it('a web tool first seeing a new version has unknown pending-since, never dropped', async () => {
    const registry: Registry = { version: '1.0.0', categories: {}, tools: [tool('page', 'web')] }
    const versions: Versions = {
      lastChecked: null,
      tools: {
        page: {
          lastAnalyzedVersion: '1.4.0',
          latestReleaseDate: null,
          history: [{ version: '1.4.0', date: '2026-10-01T00:00:00Z', type: 'unknown' }]
        }
      }
    }
    const fetcher = async (): Promise<VersionResult> => ({ version: '1.4.7', publishedAt: null, error: null })

    const result = await checkUpdates(registry, versions, {}, undefined, fetcher)

    assert.strictEqual(result.updates.length, 1)
    assert.strictEqual(result.updates[0].change, 'patch')
    assert.strictEqual(result.updates[0].pendingSince, null)
  })
})

describe('buildDigest', () => {
  const NOW = new Date('2026-12-02T07:00:00Z')
  const tool = (id: string): Tool => ({
    id, name: `Name ${id}`, category: 'official', type: 'github', source: 'x/y', url: null, status: 'active'
  })
  const empty = (): CheckResult => ({ updates: [], upToDate: [], baselined: [], errors: [] })

  const mixed = (): CheckResult => ({
    ...empty(),
    updates: [
      { tool: tool('ts'), lastVersion: '6.0.3', currentVersion: '7.0.1', change: 'major',
        pendingSince: { date: '2026-08-26T00:00:00Z', exact: true } },
      { tool: tool('bun'), lastVersion: 'bun-v1.3.14', currentVersion: 'bun-v1.4.5', change: 'minor',
        pendingSince: { date: '2026-11-04T00:00:00Z', exact: false } },
      { tool: tool('skills'), lastVersion: 'commit-38a2ff8', currentVersion: 'commit-83021e2', change: 'unknown',
        pendingSince: null },
      { tool: tool('pre'), lastVersion: '1.0.0', currentVersion: '1.1.0-rc.1', change: 'prerelease',
        pendingSince: { date: '2026-11-30T00:00:00Z', exact: true } },
      { tool: tool('pat'), lastVersion: '1.0.0', currentVersion: '1.0.1', change: 'patch',
        pendingSince: { date: '2026-11-30T00:00:00Z', exact: true } }
    ],
    errors: [{ tool: tool('nv'), error: 'HTTP 404' }],
    baselined: [{ tool: tool('fresh'), version: '2.0.0' }]
  })

  it('summarises volume and the oldest age, counting unknown ages', () => {
    const digest = buildDigest(mixed(), NOW)
    assert.strictEqual(digest.summary, '5 tools pending, oldest for 14 weeks, age unknown for 1')
    assert.ok(digest.body.split('\n')[0].includes(digest.summary))
    assert.ok(digest.body.split('\n')[0].includes('2026-12-02'))
  })

  it('marks a lower-bound oldest age with ≥', () => {
    const result = empty()
    result.updates = [mixed().updates[1]]
    assert.strictEqual(buildDigest(result, NOW).summary, '1 tool pending, oldest for ≥ 4 weeks')
  })

  it('says "age unknown" when no update has a date', () => {
    const result = empty()
    result.updates = [mixed().updates[2]]
    assert.strictEqual(buildDigest(result, NOW).summary, '1 tool pending, age unknown')
  })

  it('lists every update with its size and age, every error and every baselined tool', () => {
    const { body } = buildDigest(mixed(), NOW)
    assert.ok(body.includes('- **Name ts**: 6.0.3 → 7.0.1 · major · pending since 2026-08-26 (14 weeks)'))
    assert.ok(body.includes('- **Name bun**: bun-v1.3.14 → bun-v1.4.5 · minor · pending since ≥ 2026-11-04 (≥ 4 weeks)'))
    assert.ok(body.includes('- **Name skills**: commit-38a2ff8 → commit-83021e2 · unknown · pending since: unknown'))
    assert.ok(body.includes('· prerelease · pending since 2026-11-30 (under a week)'))
    assert.ok(body.includes('- **Name pat**: 1.0.0 → 1.0.1 · patch'))
    assert.ok(body.includes('- **Name nv**: HTTP 404'))
    assert.ok(body.includes('- **Name fresh** (now at 2.0.0)'))
  })

  it('alerts on exactly majors, errors and baselined tools', () => {
    const keys = buildDigest(mixed(), NOW).alerts.map(a => a.key)
    assert.deepStrictEqual(keys, ['major:ts@7', 'error:nv', 'unbaselined:fresh'])
  })

  it('keys a CalVer or prefixed major on the current major number', () => {
    const result = empty()
    result.updates = [
      { tool: tool('r'), lastVersion: 'v43.270.0', currentVersion: 'v45.6.0', change: 'major', pendingSince: null }
    ]
    assert.deepStrictEqual(buildDigest(result, NOW).alerts.map(a => a.key), ['major:r@45'])
  })

  it('says "Nothing pending" with no updates, still listing errors', () => {
    const result = empty()
    result.errors = [{ tool: tool('nv'), error: 'HTTP 404' }]
    const digest = buildDigest(result, NOW)
    assert.strictEqual(digest.summary, 'Nothing pending')
    assert.ok(digest.body.startsWith('**Nothing pending**'))
    assert.ok(digest.body.includes('- **Name nv**: HTTP 404'))
    assert.deepStrictEqual(digest.alerts.map(a => a.key), ['error:nv'])
  })
})
