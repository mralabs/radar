/**
 * Reports Tests
 */

import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { checkUpdates, listTools, getChangelog, sliceChangelogSince, fallbackAdvances } from '../skills/radar/scripts/core/reports.ts'
import { setGitTransport, type GitTransport, type GitAnchor } from '../skills/radar/scripts/core/api/github.ts'
import { buildDigest, groupWarnings } from '../skills/radar/scripts/core/digest.ts'
import type { Registry, Versions, Tool, CheckResult, VersionResult, WarningInfo } from '../skills/radar/scripts/core/types.ts'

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

describe('checkUpdates — a failed check with an unanalyzed range', () => {
  const tools: Tool[] = ['waiting', 'done', 'fresh'].map(id => ({
    id, name: id, category: 'c', type: 'web', source: { url: `https://${id}.example/changelog` }, url: null, status: 'active'
  }))
  const reg: Registry = { version: '1', categories: {}, tools }
  const failing = async (): Promise<VersionResult> => ({ version: null, publishedAt: null, error: 'fetch failed' })

  it('says which errored tools still have a recorded range to analyze, and leaves their record alone', async () => {
    const versions: Versions = {
      lastChecked: null,
      tools: {
        waiting: { currentVersion: '0.105.0', lastAnalyzedVersion: '0.104.0' },
        done: { currentVersion: '2.0.0', lastAnalyzedVersion: '2.0.0' }
      }
    }

    const result = await checkUpdates(reg, versions, {}, undefined, failing)

    assert.deepStrictEqual(
      result.errors.map(e => [e.tool.id, e.pending ?? null]).sort(),
      [['done', null], ['fresh', null], ['waiting', { from: '0.104.0', to: '0.105.0' }]]
    )
    assert.strictEqual(versions.tools.waiting.currentVersion, '0.105.0')
    assert.strictEqual(versions.tools.waiting.lastAnalyzedVersion, '0.104.0')

    const body = buildDigest(result, new Date('2026-12-12T00:00:00Z')).body
    assert.ok(body.includes('- **waiting**: fetch failed — still waiting for analysis from an earlier check: 0.104.0 → 0.105.0'))
    assert.ok(body.includes('- **done**: fetch failed\n') || body.endsWith('- **done**: fetch failed'))
  })
})

describe('buildDigest', () => {
  const NOW = new Date('2026-12-02T07:00:00Z')
  const tool = (id: string): Tool => ({
    id, name: `Name ${id}`, category: 'official', type: 'github', source: 'x/y', url: null, status: 'active'
  })
  const empty = (): CheckResult => ({ updates: [], upToDate: [], baselined: [], errors: [], warnings: [] })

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

  // Live 0.8.0 digest read "oldest for ≥ under a week": a lower bound under a
  // week bounds nothing, so it says what is known instead
  it('words a lower-bound age under a week without a bound sign', () => {
    const result = empty()
    result.updates = [{ ...mixed().updates[1], pendingSince: { date: '2026-11-30T00:00:00Z', exact: false } }]
    const digest = buildDigest(result, NOW)
    assert.strictEqual(digest.summary, '1 tool pending, oldest known for under a week')
    assert.ok(digest.body.includes('· minor · pending since 2026-11-30 or earlier (known for under a week)'), digest.body)
    assert.ok(!digest.body.includes('≥ under a week'))
  })

  it('keeps "under a week" for an exact age', () => {
    const result = empty()
    result.updates = [mixed().updates[3]]
    assert.strictEqual(buildDigest(result, NOW).summary, '1 tool pending, oldest for under a week')
  })

  it('says "age unknown" when no update has a date', () => {
    const result = empty()
    result.updates = [mixed().updates[2]]
    assert.strictEqual(buildDigest(result, NOW).summary, '1 tool pending, age unknown')
  })

  it('lists every update with its size and age, every error and every baselined tool', () => {
    const { body } = buildDigest(mixed(), NOW)
    assert.ok(body.includes('- **Name ts**: 6.0.3 → 7.0.1 · major · pending since 2026-08-26 (14 weeks)'))
    assert.ok(body.includes('- **Name bun**: bun-v1.3.14 → bun-v1.4.5 · minor · pending since 2026-11-04 or earlier (≥ 4 weeks)'))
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

describe('fallbackAdvances', () => {
  it('accepts the same version and a newer one under the same prefix', () => {
    assert.strictEqual(fallbackAdvances('1.2.3', '1.2.3'), true)
    assert.strictEqual(fallbackAdvances('1.2.3', '1.10.0'), true)
    assert.strictEqual(fallbackAdvances('2.0.0-rc.1', '2.0.0'), true)
    assert.strictEqual(fallbackAdvances('commit-abc1234', 'commit-def5678'), true)
    // prefixed and non-dotted forms, as long as the form is the same
    assert.strictEqual(fallbackAdvances('desktop-v2.0.16', 'desktop-v2.0.17'), true)
    assert.strictEqual(fallbackAdvances('20261209.1', '20261211.139'), true)
    assert.strictEqual(fallbackAdvances('release/2026-12-09', 'release/2026-12-12'), true)
    assert.strictEqual(fallbackAdvances('x64-v1.5.0', 'x64-v1.6.0'), true)
    assert.strictEqual(fallbackAdvances('2026-01-01', '2026-02-01'), true)
  })

  it('refuses anything that is not provably newer', () => {
    assert.strictEqual(fallbackAdvances('2.0.0', '1.9.0'), false)
    assert.strictEqual(fallbackAdvances('2.0.0', '2.0.0-rc.1'), false)
    // monorepo release on record, a bare tag or a commit pin seen by git
    assert.strictEqual(fallbackAdvances('pkg@1.2.3', '1.4.0'), false)
    assert.strictEqual(fallbackAdvances('1.2.3', 'commit-abc1234'), false)
    assert.strictEqual(fallbackAdvances('commit-abc1234', '1.2.3'), false)
    assert.strictEqual(fallbackAdvances('release/2026-12-12', 'release/2026-12-09'), false)
    assert.strictEqual(fallbackAdvances('release/2026-12-09', 'nightly/2026-12-12'), false)
    assert.strictEqual(fallbackAdvances('before-image', 'after-image'), false)
    // a number inside the family name is not a version number
    assert.strictEqual(fallbackAdvances('x64-v1.5.0', 'x86-v1.0.0'), false)
    assert.strictEqual(fallbackAdvances('x64-v1.6.0', 'x86-v1.0.0'), false)
    assert.strictEqual(fallbackAdvances('qt5-2.1.0', 'qt6-0.9.0'), false)
    assert.strictEqual(fallbackAdvances('sdk-v1/1.9.0', 'sdk-v2/0.1.0'), false)
    // month-first dates do not sort by their numbers
    assert.strictEqual(fallbackAdvances('release-11-30-2026', 'release-12-25-2025'), false)
    assert.strictEqual(fallbackAdvances('11-30-2026', '12-09-2026'), false)
  })
})

describe('checkUpdates — version from the git fallback', () => {
  const makeRegistry = (): Registry => ({
    version: '1.0.0',
    categories: { official: { name: 'Official' } },
    tools: [
      { id: 'tool-x', name: 'Tool X', category: 'official', type: 'github', source: 'x/y', url: null, status: 'active' }
    ]
  })

  const viaGit = (version: string) => async (): Promise<VersionResult> => ({
    version,
    publishedAt: null,
    error: null,
    fallback: { source: 'git', apiError: 'HTTP 403: blocked' }
  })

  it('reports the update and says the version came from git', async () => {
    const versions: Versions = {
      lastChecked: null,
      tools: { 'tool-x': { currentVersion: '1.0.0', lastAnalyzedVersion: '1.0.0' } }
    }

    const result = await checkUpdates(makeRegistry(), versions, {}, undefined, viaGit('1.1.0'))

    assert.strictEqual(result.updates.length, 1)
    assert.strictEqual(result.errors.length, 0)
    assert.strictEqual(result.warnings.length, 1)
    assert.match(result.warnings[0].warning, /1\.1\.0 read from git tags/)
    assert.match(result.warnings[0].warning, /HTTP 403: blocked/)
    assert.strictEqual(versions.tools['tool-x'].currentVersion, '1.1.0')
  })

  it('keeps the release date the API recorded when the version is unchanged', async () => {
    const versions: Versions = {
      lastChecked: null,
      tools: {
        'tool-x': { currentVersion: '1.0.0', lastAnalyzedVersion: '1.0.0', latestReleaseDate: '2026-03-01T00:00:00Z' }
      }
    }

    const result = await checkUpdates(makeRegistry(), versions, {}, undefined, viaGit('1.0.0'))

    assert.strictEqual(result.upToDate.length, 1)
    assert.strictEqual(versions.tools['tool-x'].latestReleaseDate, '2026-03-01T00:00:00Z')
  })

  it('keeps the recorded state and errors when git disagrees with it', async () => {
    const versions: Versions = {
      lastChecked: null,
      tools: {
        'tool-x': { currentVersion: 'pkg@2.0.0', lastAnalyzedVersion: 'pkg@2.0.0', latestReleaseDate: '2026-03-01T00:00:00Z' }
      }
    }

    const result = await checkUpdates(makeRegistry(), versions, {}, undefined, viaGit('1.4.0'))

    assert.strictEqual(result.updates.length, 0)
    assert.strictEqual(result.warnings.length, 0)
    assert.strictEqual(result.errors.length, 1)
    assert.match(result.errors[0].error, /git tags show 1\.4\.0.*recorded pkg@2\.0\.0.*state kept/)
    assert.strictEqual(versions.tools['tool-x'].currentVersion, 'pkg@2.0.0')
    assert.strictEqual(versions.tools['tool-x'].latestReleaseDate, '2026-03-01T00:00:00Z')
    assert.strictEqual(versions.tools['tool-x'].history, undefined)
  })

  const viaApi = (version: string, publishedAt: string | null = '2026-11-20T00:00:00Z') =>
    async (): Promise<VersionResult> => ({ version, publishedAt, error: null })

  it('marks a version accepted from git, in the record and in its history entry', async () => {
    const versions: Versions = {
      lastChecked: null,
      tools: { 'tool-x': { currentVersion: '2.0.0', lastAnalyzedVersion: '2.0.0' } }
    }

    await checkUpdates(makeRegistry(), versions, {}, undefined, viaGit('3.0.0'))

    assert.strictEqual(versions.tools['tool-x'].currentVersionSource, 'git')
    assert.strictEqual(versions.tools['tool-x'].history?.[0].version, '3.0.0')
    assert.strictEqual(versions.tools['tool-x'].history?.[0].source, 'git')
  })

  it('leaves an API record an API record when git merely repeats it', async () => {
    const versions: Versions = {
      lastChecked: null,
      tools: { 'tool-x': { currentVersion: '1.0.0', lastAnalyzedVersion: '1.0.0' } }
    }

    await checkUpdates(makeRegistry(), versions, {}, undefined, viaGit('1.0.0'))

    assert.strictEqual(versions.tools['tool-x'].currentVersionSource, undefined)
  })

  it('does not report a downgrade when the API returns and is behind the git record', async () => {
    const versions: Versions = {
      lastChecked: null,
      tools: { 'tool-x': { currentVersion: '2.0.0', lastAnalyzedVersion: '2.0.0' } }
    }
    const registry = makeRegistry()
    await checkUpdates(registry, versions, {}, undefined, viaGit('3.0.0'))
    versions.tools['tool-x'].lastAnalyzedVersion = '3.0.0' // analyzed in the blocked session

    const seen: Array<string | null> = []
    const result = await checkUpdates(
      registry, versions, {},
      { onToolResult: (_t, res) => seen.push(res.version) },
      viaApi('2.0.0')
    )

    assert.strictEqual(result.updates.length, 0)
    assert.strictEqual(result.errors.length, 0)
    assert.deepStrictEqual(result.upToDate.map(u => u.version), ['3.0.0'])
    assert.match(result.warnings[0].warning, /latest release is 2\.0\.0, but 3\.0\.0 was recorded from git/)
    assert.deepStrictEqual(seen, ['3.0.0'])
    assert.strictEqual(versions.tools['tool-x'].currentVersion, '3.0.0')
    assert.strictEqual(versions.tools['tool-x'].currentVersionSource, 'git')
    assert.deepStrictEqual(versions.tools['tool-x'].history?.map(h => h.version), ['3.0.0'])
  })

  it('clears the git mark and fixes the date once the API confirms the version', async () => {
    const versions: Versions = {
      lastChecked: null,
      tools: { 'tool-x': { currentVersion: '1.0.0', lastAnalyzedVersion: '1.0.0' } }
    }
    const registry = makeRegistry()
    await checkUpdates(registry, versions, {}, undefined, viaGit('1.1.0'))

    const result = await checkUpdates(registry, versions, {}, undefined, viaApi('1.1.0'))

    assert.strictEqual(result.warnings.length, 0)
    assert.strictEqual(result.updates.length, 1)
    const data = versions.tools['tool-x']
    assert.strictEqual(data.currentVersionSource, undefined)
    assert.strictEqual(data.latestReleaseDate, '2026-11-20T00:00:00Z')
    assert.deepStrictEqual(data.history?.[0], {
      version: '1.1.0',
      date: '2026-11-20T00:00:00Z',
      type: 'minor',
      breaking: false
    })
  })

  it('treats a newer API version after a git record as a plain update', async () => {
    const versions: Versions = {
      lastChecked: null,
      tools: { 'tool-x': { currentVersion: '1.0.0', lastAnalyzedVersion: '1.0.0' } }
    }
    const registry = makeRegistry()
    await checkUpdates(registry, versions, {}, undefined, viaGit('1.1.0'))

    const result = await checkUpdates(registry, versions, {}, undefined, viaApi('1.2.0'))

    assert.strictEqual(result.warnings.length, 0)
    assert.strictEqual(result.updates[0].currentVersion, '1.2.0')
    assert.strictEqual(versions.tools['tool-x'].currentVersionSource, undefined)
  })

  it('lets the API replace a git record it cannot be compared with, and re-anchors a git-only baseline', async () => {
    const versions: Versions = { lastChecked: null, tools: {} }
    const registry = makeRegistry()
    // first sighting happened through git: baseline 1.4.0
    await checkUpdates(registry, versions, {}, undefined, viaGit('1.4.0'))

    const result = await checkUpdates(registry, versions, {}, undefined, viaApi('pkg@2.0.0'))

    const data = versions.tools['tool-x']
    assert.strictEqual(data.currentVersion, 'pkg@2.0.0')
    assert.strictEqual(data.lastAnalyzedVersion, 'pkg@2.0.0')
    assert.strictEqual(data.currentVersionSource, undefined)
    assert.deepStrictEqual(data.history?.map(h => h.version), ['pkg@2.0.0'])
    assert.strictEqual(result.updates.length, 0)
    assert.match(result.warnings[0].warning, /not comparable — record replaced, tracking re-anchored/)
  })

  it('hands the fetcher the version on record, null on first sight', async () => {
    const versions: Versions = {
      lastChecked: null,
      tools: { 'tool-x': { currentVersion: 'desktop-v2.0.16', lastAnalyzedVersion: 'desktop-v2.0.16' } }
    }
    const seen: Array<string | null> = []
    const fetcher = async (_tool: Tool, recorded: string | null): Promise<VersionResult> => {
      seen.push(recorded)
      return { version: 'desktop-v2.0.16', publishedAt: null, error: null }
    }

    await checkUpdates(makeRegistry(), versions, {}, undefined, fetcher)
    await checkUpdates(makeRegistry(), { lastChecked: null, tools: {} }, {}, undefined, fetcher)

    assert.deepStrictEqual(seen, ['desktop-v2.0.16', null])
  })

  it('lists git-checked tools in the digest', async () => {
    const versions: Versions = {
      lastChecked: null,
      tools: { 'tool-x': { currentVersion: '1.0.0', lastAnalyzedVersion: '1.0.0' } }
    }
    const result = await checkUpdates(makeRegistry(), versions, {}, undefined, viaGit('1.0.0'))

    const digest = buildDigest(result, new Date('2026-06-01T00:00:00Z'))

    assert.ok(digest.body.includes('### ⚠ Versions that involve git tags'))
    assert.ok(digest.body.includes('- **Tool X**: version 1.0.0 read from git tags'))
  })
})

describe('getChangelog — GitHub API refused', () => {
  const realFetch = globalThis.fetch

  afterEach(() => {
    globalThis.fetch = realFetch
    setGitTransport(null)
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

  const CHANGELOG = '## 2.0.0\n- new stuff\n## 1.0.0\n- old stuff\n'

  /** api.github.com answers 403; raw.githubusercontent.com answers per `raw` */
  function blockApi(raw: (url: string) => Response): string[] {
    const requested: string[] = []
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input)
      requested.push(url)
      if (url.startsWith('https://api.github.com/')) return new Response('blocked', { status: 403 })
      return raw(url)
    }) as typeof fetch
    return requested
  }

  const gitWithFile = (file: { path: string; text: string } | null): GitTransport => ({
    async listRefs() {
      return null
    },
    async readFirstFile() {
      return file
    },
    async listCommits() {
      return null
    }
  })

  /** A transport with no changelog file: only tags and a commit log */
  const gitWithLog = (
    tags: string[],
    log: (since: GitAnchor | null, limit: number) => string | null
  ): GitTransport => ({
    async listRefs() {
      return tags.map(tag => `${'f'.repeat(40)}\trefs/tags/${tag}`).join('\n')
    },
    async readFirstFile() {
      return null
    },
    async listCommits(_repo, since, limit) {
      return log(since, limit)
    }
  })

  it('reads the changelog as a raw file and says release notes were not read', async () => {
    const requested = blockApi(url =>
      url.endsWith('/o/r/HEAD/CHANGELOG.md') ? new Response(CHANGELOG) : new Response('', { status: 404 })
    )

    const result = await getChangelog(registry, 'lib', versions)

    assert.strictEqual(result?.type, 'changelog-file')
    assert.strictEqual(result?.path, 'CHANGELOG.md')
    assert.ok(result?.markdown?.includes('new stuff'))
    assert.strictEqual(result?.markdown?.includes('old stuff'), false)
    assert.match(result?.warning ?? '', /GitHub API unavailable \(HTTP 403: blocked\)/)
    assert.match(result?.warning ?? '', /read as a raw file/)
    assert.match(result?.warning ?? '', /release notes were NOT read/)
    assert.ok(requested.includes('https://raw.githubusercontent.com/o/r/HEAD/CHANGELOG.md'))
  })

  it('reads the changelog with git when the raw host is blocked too', async () => {
    const requested = blockApi(() => new Response('blocked', { status: 403 }))
    setGitTransport(gitWithFile({ path: 'CHANGES.md', text: CHANGELOG }))

    const result = await getChangelog(registry, 'lib', versions)

    assert.strictEqual(result?.type, 'changelog-file')
    assert.strictEqual(result?.path, 'CHANGES.md')
    assert.match(result?.warning ?? '', /read with git/)
    // one refusal from the raw host is enough — the second path is not tried
    assert.strictEqual(requested.filter(u => u.startsWith('https://raw.')).length, 1)
  })

  it('hands the releases page and the range to the agent when nothing is readable', async () => {
    blockApi(() => new Response('blocked', { status: 403 }))
    setGitTransport(gitWithFile(null))

    const result = await getChangelog(registry, 'lib', versions)

    assert.strictEqual(result?.type, 'web')
    assert.strictEqual(result?.url, 'https://github.com/o/r/releases')
    assert.strictEqual(result?.error, undefined)
    assert.match(result?.warning ?? '', /Fetch https:\/\/github\.com\/o\/r\/releases yourself and analyze 1\.0\.0 → 2\.0\.0/)
    assert.match(result?.warning ?? '', /does not mean nothing changed/)
  })

  it('hands over, naming the file, when the file shows nothing after the anchor', async () => {
    blockApi(url =>
      url.endsWith('/CHANGELOG.md') ? new Response('## 1.0.0\n- old stuff\n') : new Response('', { status: 404 })
    )

    const result = await getChangelog(registry, 'lib', versions)

    assert.strictEqual(result?.type, 'web')
    assert.match(result?.warning ?? '', /CHANGELOG\.md shows no section newer than 1\.0\.0/)
  })

  const sha = (c: string): string => c.repeat(40)
  const LOG =
    `${sha('a')}\t2026-12-10T10:00:00Z\tfeat: queue prompts while a question is open\n` +
    `${sha('b')}\t2026-12-09T09:00:00Z\tfix: tab strip\twith a tab in the subject\n`

  it('falls back to commit subjects read with git when no file is readable', async () => {
    blockApi(() => new Response('blocked', { status: 403 }))
    const asked: Array<[GitAnchor | null, number]> = []
    setGitTransport(
      gitWithLog(['v0.9.0', '1.0.0', 'v1.1.0'], (since, limit) => {
        asked.push([since, limit])
        return LOG
      })
    )

    const result = await getChangelog(registry, 'lib', versions)

    assert.strictEqual(result?.type, 'commits')
    assert.deepStrictEqual(result?.commits, [
      { sha: 'aaaaaaa', date: '2026-12-10', message: 'feat: queue prompts while a question is open' },
      { sha: 'bbbbbbb', date: '2026-12-09', message: 'fix: tab strip\twith a tab in the subject' }
    ])
    // the spelling that exists, asked once
    assert.deepStrictEqual(asked, [[{ tag: '1.0.0' }, 301]])
    assert.match(result?.warning ?? '', /commit subjects read with git, NOT release notes/)
    assert.match(result?.warning ?? '', /fetch https:\/\/github\.com\/o\/r\/releases/)
    assert.doesNotMatch(result?.warning ?? '', /not resolvable|limit reached/)
  })

  it('says so when the anchor tag is gone and only the newest commits are shown', async () => {
    blockApi(() => new Response('blocked', { status: 403 }))
    setGitTransport(gitWithLog(['v2.0.0'], since => (since === null ? LOG : null)))

    const result = await getChangelog(registry, 'lib', versions)

    assert.strictEqual(result?.type, 'commits')
    assert.match(result?.warning ?? '', /Anchor 1\.0\.0 not resolvable — showing only the latest 2 commits/)
  })

  it('does not show the commits BEFORE the anchor when the tag exists but its range cannot be read', async () => {
    blockApi(() => new Response('blocked', { status: 403 }))
    // e.g. the tag is at HEAD (the cut clone is empty and fails) or a timeout
    setGitTransport(gitWithLog(['v1.0.0'], since => (since === null ? LOG : null)))

    const result = await getChangelog(registry, 'lib', versions)

    assert.strictEqual(result?.type, 'web')
    assert.strictEqual(result?.commits, undefined)
    assert.match(result?.warning ?? '', /Nothing shown here does not mean nothing changed/)
  })

  it('says when the commit limit cut the range', async () => {
    blockApi(() => new Response('blocked', { status: 403 }))
    const many = Array.from({ length: 301 }, (_, n) => `${String(n).padStart(40, '0')}\t2026-12-10T10:00:00Z\tc${n}`)
    setGitTransport(gitWithLog(['v1.0.0'], () => many.join('\n')))

    const result = await getChangelog(registry, 'lib', versions)

    assert.strictEqual(result?.commits?.length, 300)
    assert.match(result?.warning ?? '', /newest 300 commits since 1\.0\.0 — radar's commit fetch limit reached/)
  })

  const pinnedAt = (pin: string): Versions => ({
    lastChecked: null,
    tools: { lib: { currentVersion: 'commit-aaaaaaa', lastAnalyzedVersion: pin } }
  })

  it('leaves a commit-pin range to git, so commits merged in after the pin are not lost', async () => {
    blockApi(() => new Response('blocked', { status: 403 }))
    const asked: Array<GitAnchor | null> = []
    setGitTransport(
      gitWithLog([], since => {
        asked.push(since)
        // what `e0c5abc..HEAD` returns: both, although b was written before the pin
        return LOG
      })
    )

    const result = await getChangelog(registry, 'lib', pinnedAt('commit-e0c5abc'))

    assert.deepStrictEqual(asked, [{ commit: 'e0c5abc' }])
    assert.deepStrictEqual(result?.commits?.map(c => c.sha), ['aaaaaaa', 'bbbbbbb'])
    assert.doesNotMatch(result?.warning ?? '', /not resolvable/)
  })

  it('shows only the latest commits, and says so, for a pin that is too short or no longer in reach', async () => {
    blockApi(() => new Response('blocked', { status: 403 }))
    const asked: Array<GitAnchor | null> = []
    setGitTransport(
      gitWithLog([], since => {
        asked.push(since)
        return since === null ? LOG : null
      })
    )

    const short = await getChangelog(registry, 'lib', pinnedAt('commit-a'))
    const gone = await getChangelog(registry, 'lib', pinnedAt('commit-e0c5abc'))

    assert.deepStrictEqual(asked, [null, { commit: 'e0c5abc' }, null])
    for (const result of [short, gone]) {
      assert.match(result?.warning ?? '', /not resolvable — showing only the latest 2 commits/)
    }
  })

  it('refuses a changelog setting that is not a string instead of crashing', async () => {
    blockApi(() => new Response('', { status: 404 }))
    for (const bad of [123, true, ['docs/x.md'], { path: 'x' }]) {
      const tool = { ...registry.tools[0], source: { repo: 'o/r', changelog: bad } } as unknown as Tool
      const result = await getChangelog({ ...registry, tools: [tool] }, 'lib', versions)
      assert.match(result?.warning ?? '', /source\.changelog for lib must be one string/)
    }
  })

  it('refuses a repo value that is not owner/repo before any request is made', async () => {
    const requested = blockApi(() => new Response('', { status: 404 }))
    const tool = { ...registry.tools[0], source: '../../user' }
    const result = await getChangelog({ ...registry, tools: [tool] }, 'lib', versions)

    assert.match(result?.error ?? '', /No GitHub repo resolvable/)
    assert.deepStrictEqual(requested, [])
  })

  it('reads the file the registry names before the usual ones', async () => {
    const requested = blockApi(url =>
      url.endsWith('/o/r/HEAD/docs/changelog.md') ? new Response(CHANGELOG) : new Response('', { status: 404 })
    )
    const named: Registry = {
      ...registry,
      tools: [{ ...registry.tools[0], source: { repo: 'o/r', changelog: './docs/changelog.md' } }]
    }

    const result = await getChangelog(named, 'lib', versions)

    assert.strictEqual(result?.type, 'changelog-file')
    assert.strictEqual(result?.path, 'docs/changelog.md')
    assert.strictEqual(requested.filter(u => u.startsWith('https://raw.'))[0], 'https://raw.githubusercontent.com/o/r/HEAD/docs/changelog.md')
  })

  it('hands over the page the registry names instead of the releases page', async () => {
    blockApi(() => new Response('blocked', { status: 403 }))
    const named: Registry = {
      ...registry,
      tools: [{ ...registry.tools[0], source: { repo: 'o/r', changelog: 'https://lib.example/changelog' } }]
    }

    const result = await getChangelog(named, 'lib', versions)

    assert.strictEqual(result?.type, 'web')
    assert.strictEqual(result?.url, 'https://lib.example/changelog')
  })

  it('refuses a changelog value that is not a repo path or an https URL, and says so', async () => {
    const requested = blockApi(() => new Response('', { status: 404 }))
    for (const bad of ['../../etc/passwd', 'http://plain.example/x', 'docs/$(id).md']) {
      const named: Registry = {
        ...registry,
        tools: [{ ...registry.tools[0], source: { repo: 'o/r', changelog: bad } }]
      }
      const result = await getChangelog(named, 'lib', versions)
      assert.match(result?.warning ?? '', /neither an https URL nor a file path inside the repo — ignored/, bad)
    }
    assert.strictEqual(requested.some(u => u.includes('passwd') || u.includes('$(id)')), false)
  })

  it('says a changelog written beside source is read by nothing', async () => {
    blockApi(() => new Response('', { status: 404 }))
    const misplaced = { ...registry.tools[0], changelog: 'docs/changelog.md' } as Tool
    const result = await getChangelog({ ...registry, tools: [misplaced] }, 'lib', versions)

    assert.match(result?.warning ?? '', /"changelog" belongs inside "source" for lib/)
  })

  it("reads an npm package's own changelog where the registry says it is, without the monorepo caveat", async () => {
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input)
      if (url.startsWith('https://registry.npmjs.org/')) {
        return Response.json({ repository: { type: 'git', url: 'git+https://github.com/vuejs/pinia.git' } })
      }
      if (url.startsWith('https://api.github.com/')) return new Response('blocked', { status: 403 })
      return url.endsWith('/vuejs/pinia/HEAD/packages/pinia/CHANGELOG.md')
        ? new Response(CHANGELOG)
        : new Response('', { status: 404 })
    }) as typeof fetch
    const npmRegistry: Registry = {
      ...registry,
      tools: [{
        id: 'lib', name: 'Lib', category: 'deps', type: 'npm', url: null, status: 'active',
        source: { package: 'pinia', changelog: 'packages/pinia/CHANGELOG.md' }
      }]
    }

    const result = await getChangelog(npmRegistry, 'lib', versions)

    assert.strictEqual(result?.path, 'packages/pinia/CHANGELOG.md')
    assert.doesNotMatch(result?.warning ?? '', /monorepo/)
  })

  it('stays an error when there is no network at all — the agent could not fetch either', async () => {
    globalThis.fetch = (async () => {
      throw new TypeError('fetch failed')
    }) as typeof fetch
    setGitTransport(gitWithFile(null))

    const result = await getChangelog(registry, 'lib', versions)

    assert.strictEqual(result?.type, 'releases')
    assert.strictEqual(result?.error, 'fetch failed')
  })
})

describe('groupWarnings', () => {
  const tool = (name: string): Tool => ({
    id: name.toLowerCase(), name, category: 'c', type: 'github', source: `o/${name}`, url: null, status: 'active'
  })
  const viaGit = (name: string, version: string, apiError: string): WarningInfo => ({
    tool: tool(name),
    warning: `version ${version} read from git tags — GitHub API unavailable (${apiError}). Release date unknown; a tag is not always a published release.`,
    viaGit: { version, apiError }
  })

  it('states a shared API error once and still names every tool and version', () => {
    const other: WarningInfo = { tool: tool('Odd'), warning: 'the GitHub API reports 1.0.0, record kept' }
    const groups = groupWarnings([
      viaGit('A', '1.0.0', 'HTTP 403: blocked'),
      other,
      viaGit('B', 'app-v2', 'HTTP 403: blocked'),
      viaGit('C', '3.0.0', 'HTTP 401: Bad credentials')
    ])

    assert.strictEqual(groups.length, 3)
    assert.deepStrictEqual(groups[0], {
      cause:
        'GitHub API unavailable (HTTP 403: blocked) — 2 versions were read from git tags instead. ' +
        'Release dates unknown; a tag is not always a published release.',
      tools: [{ name: 'A', version: '1.0.0' }, { name: 'B', version: 'app-v2' }]
    })
    // a different warning, and a cause with one tool, stay whole
    assert.strictEqual(groups[1], other)
    assert.strictEqual('warning' in groups[2] && groups[2].tool.name, 'C')
  })

  it('writes the grouped form into the digest', () => {
    const result: CheckResult = {
      updates: [], upToDate: [], baselined: [], errors: [],
      warnings: [viaGit('A', '1.0.0', 'HTTP 403: blocked'), viaGit('B', '2.0.0', 'HTTP 403: blocked')]
    }
    const body = buildDigest(result, new Date('2026-12-12T00:00:00Z')).body

    assert.strictEqual(body.split('HTTP 403: blocked').length - 1, 1)
    assert.ok(body.includes('  - **A**: 1.0.0'))
    assert.ok(body.includes('  - **B**: 2.0.0'))
  })
})
