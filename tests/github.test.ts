/**
 * GitHub API Tests — network stubbed, deterministic
 */

import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { getGitHubVersion, getGitHubReleasesSince, getGitHubCommitsSince, getLatestTagSha, getGitHubFileText, extractGitHubRepo, tagMatchesVersion, pickLatestTag, setGitTransport, type GitTransport } from '../skills/radar/scripts/core/api/github.ts'

const realFetch = globalThis.fetch

function stubReleasePages(pages: Array<Array<{ tag_name: string }>>): string[] {
  const requested: string[] = []
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input)
    requested.push(url)
    const page = Number(new URL(url).searchParams.get('page') ?? '1')
    return Response.json(pages[page - 1] ?? [])
  }) as typeof fetch
  return requested
}

afterEach(() => {
  globalThis.fetch = realFetch
  setGitTransport(null)
})

describe('extractGitHubRepo', () => {
  it('parses common repository url forms', () => {
    assert.strictEqual(extractGitHubRepo('git+https://github.com/owner/repo.git'), 'owner/repo')
    assert.strictEqual(extractGitHubRepo('https://github.com/owner/repo'), 'owner/repo')
    assert.strictEqual(extractGitHubRepo('git://github.com/owner/repo.git'), 'owner/repo')
    assert.strictEqual(extractGitHubRepo('https://github.com/owner/repo/tree/main'), 'owner/repo')
    assert.strictEqual(extractGitHubRepo('https://example.com/owner/repo'), null)
    assert.strictEqual(extractGitHubRepo(null), null)
  })
})

describe('tagMatchesVersion', () => {
  it('matches plain and v-prefixed tags', () => {
    assert.strictEqual(tagMatchesVersion('v1.2.3', '1.2.3'), true)
    assert.strictEqual(tagMatchesVersion('1.2.3', 'v1.2.3'), true)
  })

  it('matches monorepo tag styles only for the tracked package', () => {
    assert.strictEqual(tagMatchesVersion('mypkg@1.2.3', '1.2.3', 'mypkg'), true)
    assert.strictEqual(tagMatchesVersion('mypkg@v1.2.3', '1.2.3', 'mypkg'), true)
    assert.strictEqual(tagMatchesVersion('mypkg/v1.2.3', '1.2.3', 'mypkg'), true)
    assert.strictEqual(tagMatchesVersion('mypkg-v1.2.3', '1.2.3', 'mypkg'), true)
    assert.strictEqual(tagMatchesVersion('@scope/mypkg@1.2.3', '1.2.3', '@scope/mypkg'), true)
  })

  it("never matches another package's tag (silent wrong-anchor bug)", () => {
    assert.strictEqual(tagMatchesVersion('otherpkg@1.2.3', '1.2.3', 'mypkg'), false)
    // without a package name, monorepo styles do not match at all
    assert.strictEqual(tagMatchesVersion('mypkg@1.2.3', '1.2.3'), false)
  })

  it('does not false-positive on version suffixes', () => {
    assert.strictEqual(tagMatchesVersion('v11.2.3', '1.2.3'), false)
    assert.strictEqual(tagMatchesVersion('mypkg@11.2.3', '1.2.3', 'mypkg'), false)
  })
})

describe('getGitHubReleasesSince — package-scoped anchors', () => {
  it("passes another package's tag and stops at the tracked one", async () => {
    stubReleasePages([[
      { tag_name: 'mypkg@2.0.0' },
      { tag_name: 'otherpkg@1.2.3' }, // wrong-anchor candidate
      { tag_name: 'mypkg@1.5.0' },
      { tag_name: 'mypkg@1.2.3' }     // real anchor
    ]])

    const result = await getGitHubReleasesSince('o/r', '1.2.3', 5, 'mypkg')

    assert.deepStrictEqual(result.releases.map(r => r.tag_name), [
      'mypkg@2.0.0',
      'otherpkg@1.2.3',
      'mypkg@1.5.0'
    ])
    assert.strictEqual(result.anchorFound, true)
  })
})

describe('getGitHubReleasesSince', () => {
  it('collects releases until the anchor version, across pages', async () => {
    const page1 = Array.from({ length: 100 }, (_, i) => ({ tag_name: `v9.${99 - i}.0` }))
    const page2 = [{ tag_name: 'v8.2.0' }, { tag_name: 'v8.1.0' }, { tag_name: 'v8.0.0' }]
    stubReleasePages([page1, page2])

    const result = await getGitHubReleasesSince('o/r', '8.1.0')

    // everything newer than 8.1.0: 100 from page 1 + v8.2.0
    assert.strictEqual(result.releases.length, 101)
    assert.strictEqual(result.releases.at(-1)?.tag_name, 'v8.2.0')
    assert.strictEqual(result.anchorFound, true)
    assert.strictEqual(result.truncated, false)
  })

  it('reports anchorFound=false when the anchor is not among tags', async () => {
    stubReleasePages([[{ tag_name: 'v2.0.0' }, { tag_name: 'v1.5.0' }]])

    const result = await getGitHubReleasesSince('o/r', '1.0.0')

    assert.strictEqual(result.releases.length, 2)
    assert.strictEqual(result.anchorFound, false)
  })

  it('reports truncated=true when the anchor lies beyond the page cap', async () => {
    const fullPage = (major: number) =>
      Array.from({ length: 100 }, (_, i) => ({ tag_name: `v${major}.${99 - i}.0` }))
    // anchor would be on page 6, past the default 5-page cap
    const requested = stubReleasePages([
      fullPage(9), fullPage(8), fullPage(7), fullPage(6), fullPage(5),
      [{ tag_name: 'v0.1.0' }]
    ])

    const result = await getGitHubReleasesSince('o/r', '0.1.0')

    assert.strictEqual(requested.length, 5)
    assert.strictEqual(result.releases.length, 500)
    assert.strictEqual(result.anchorFound, false)
    assert.strictEqual(result.truncated, true)
  })

  it('fetches a single page when no anchor exists (baseline case)', async () => {
    const requested = stubReleasePages([
      Array.from({ length: 100 }, (_, i) => ({ tag_name: `v${i}` })),
      [{ tag_name: 'old' }]
    ])

    const result = await getGitHubReleasesSince('o/r', null)

    assert.strictEqual(result.releases.length, 100)
    assert.strictEqual(result.anchorFound, true)
    assert.strictEqual(requested.length, 1)
  })
})

describe('getGitHubCommitsSince', () => {
  function stubCompare(handler: (url: string) => Response): void {
    globalThis.fetch = (async (input: string | URL | Request) =>
      handler(String(input))) as typeof fetch
  }

  const commit = (sha: string) => ({
    sha,
    commit: { author: { date: '2026-01-01' }, message: `msg ${sha}` }
  })

  it('collects the full range across pages, newest first', async () => {
    stubCompare(url => {
      const page = Number(new URL(url).searchParams.get('page'))
      const pages = [
        Array.from({ length: 100 }, (_, i) => commit(`a${i}`)),
        Array.from({ length: 20 }, (_, i) => commit(`b${i}`))
      ]
      return Response.json({ total_commits: 120, commits: pages[page - 1] ?? [] })
    })

    const result = await getGitHubCommitsSince('o/r', '1.2.3')

    assert.strictEqual(result.commits.length, 120)
    assert.strictEqual(result.anchorFound, true)
    assert.strictEqual(result.truncated, false)
    assert.strictEqual(result.commits[0].sha, 'b19') // reversed: newest first
  })

  it('retries with v prefix when the bare ref 404s', async () => {
    const tried: string[] = []
    stubCompare(url => {
      tried.push(decodeURIComponent(url))
      if (url.includes('v1.2.3')) {
        return Response.json({ total_commits: 1, commits: [commit('x')] })
      }
      return new Response('not found', { status: 404 })
    })

    const result = await getGitHubCommitsSince('o/r', '1.2.3')

    assert.strictEqual(result.anchorFound, true)
    assert.strictEqual(result.commits.length, 1)
    assert.strictEqual(tried.some(u => u.includes('/compare/1.2.3...HEAD')), true)
  })

  it('resolves commit-<sha> anchors', async () => {
    stubCompare(url =>
      url.includes('abc1234')
        ? Response.json({ total_commits: 2, commits: [commit('c1'), commit('c2')] })
        : new Response('not found', { status: 404 })
    )

    const result = await getGitHubCommitsSince('o/r', 'commit-abc1234')

    assert.strictEqual(result.anchorFound, true)
    assert.strictEqual(result.commits.length, 2)
  })

  it('reports truncated when the fetch limit hides older commits', async () => {
    stubCompare(url => {
      const page = Number(new URL(url).searchParams.get('page'))
      const commits = page <= 3 ? Array.from({ length: 100 }, (_, i) => commit(`p${page}-${i}`)) : []
      return Response.json({ total_commits: 400, commits })
    })

    const result = await getGitHubCommitsSince('o/r', '1.0.0')

    assert.strictEqual(result.commits.length, 300)
    assert.strictEqual(result.truncated, true)
    assert.strictEqual(result.totalCommits, 400)
  })

  it('reports anchorFound=false when no ref spelling resolves', async () => {
    stubCompare(() => new Response('not found', { status: 404 }))

    const result = await getGitHubCommitsSince('o/r', '9.9.9')

    assert.strictEqual(result.anchorFound, false)
    assert.strictEqual(result.commits.length, 0)
  })
})

describe('getLatestTagSha', () => {
  function stubTags(tags: Array<{ name: string; commit: { sha: string } }>): void {
    globalThis.fetch = (async (_input: string | URL | Request) => Response.json(tags)) as typeof fetch
  }

  it('picks the highest semver, not the API order', async () => {
    stubTags([
      { name: 'v0.9.0', commit: { sha: 'old' } },
      { name: 'v0.10.0', commit: { sha: 'newest' } },
      { name: 'v0.2.0', commit: { sha: 'ancient' } }
    ])

    const result = await getLatestTagSha('o/r')

    assert.strictEqual(result?.tag, 'v0.10.0')
    assert.strictEqual(result?.sha, 'newest')
  })

  it('ignores non-release tags', async () => {
    stubTags([
      { name: 'nightly', commit: { sha: 'x' } },
      { name: 'v1.0.0-rc.1', commit: { sha: 'y' } },
      { name: 'v1.0.0', commit: { sha: 'release' } }
    ])

    assert.strictEqual((await getLatestTagSha('o/r'))?.sha, 'release')
  })

  it('returns null when no release tags exist', async () => {
    stubTags([])
    assert.strictEqual(await getLatestTagSha('o/r'), null)
  })
})

describe('getGitHubFileText', () => {
  it('fetches at the given ref and decodes base64', async () => {
    let seen = ''
    globalThis.fetch = (async (input: string | URL | Request) => {
      seen = String(input)
      return Response.json({
        content: Buffer.from('name: radar check').toString('base64'),
        encoding: 'base64'
      })
    }) as typeof fetch

    const text = await getGitHubFileText('o/r', 'action.yml', 'abc123')

    assert.strictEqual(text, 'name: radar check')
    assert.ok(seen.includes('/repos/o/r/contents/action.yml?ref=abc123'))
  })

  it('returns null when the file does not exist at the ref', async () => {
    globalThis.fetch = (async (_input: string | URL | Request) =>
      new Response('not found', { status: 404 })) as typeof fetch

    assert.strictEqual(await getGitHubFileText('o/r', 'action.yml', 'abc123'), null)
  })
})

const refs = (...names: string[]): string =>
  names.map((n, i) => `${String(i).padStart(40, '0')}\trefs/tags/${n}`).join('\n') + '\n'

describe('pickLatestTag', () => {
  it('picks the highest stable version, not the last line', () => {
    const pick = pickLatestTag(refs('v1.9.0', 'v1.10.0', 'v1.2.0', '0.9.9'))
    assert.deepStrictEqual(pick, { version: '1.10.0', tagCount: 4 })
  })

  it('ignores pre-releases while a stable tag exists — releases/latest never returns one', () => {
    assert.strictEqual(pickLatestTag(refs('v2.0.0-rc.1', 'v1.4.0', 'v2.0.0-beta')).version, '1.4.0')
  })

  it('falls back to the newest pre-release when nothing stable is tagged', () => {
    assert.strictEqual(pickLatestTag(refs('v0.1.0-alpha.2', 'v0.1.0-alpha.10')).version, '0.1.0-alpha.10')
  })

  it('does not guess among tags that are not plain versions', () => {
    assert.deepStrictEqual(pickLatestTag(refs('pkg@1.2.3', 'nightly', '2026-01-01')), {
      version: null,
      tagCount: 3
    })
  })

  it('reports an empty remote as zero tags', () => {
    assert.deepStrictEqual(pickLatestTag(''), { version: null, tagCount: 0 })
  })
})

describe('pickLatestTag — with the recorded version as the form to look for', () => {
  it('follows a product prefix in a repo that tags several products', () => {
    const tags = refs('desktop-v2.0.16', 'desktop-v2.0.17', 'cli-v9.0.0', 'ynab@1.0.2', 'desktop-v2.0.9')
    assert.strictEqual(pickLatestTag(tags, 'desktop-v2.0.16').version, 'desktop-v2.0.17')
  })

  it('skips pre-releases and malformed tags that only resemble the form', () => {
    const tags = refs(
      'rust-v0.175.0', 'rust-v0.177.3', 'rust-v0.178.0-alpha.4', 'rust-vrust-v0.200.0-alpha.1',
      'rust-v.0.300.0', 'sculptor-v0.51.0rc2'
    )
    assert.strictEqual(pickLatestTag(tags, 'rust-v0.175.0').version, 'rust-v0.177.3')
  })

  it('keeps a schema line apart from plain tags with higher-looking numbers', () => {
    const tags = refs('v1.9.1', 'schema-v1.36.1', 'schema-v1.37.0', 'schema-v1.38.0-alpha.1')
    assert.strictEqual(pickLatestTag(tags, 'schema-v1.36.1').version, 'schema-v1.37.0')
  })

  it('orders two-part and date-style forms by their numbers', () => {
    assert.strictEqual(
      pickLatestTag(refs('v20261211.139', 'v20261211.13', 'android-v20261212.1'), '20261209.1').version,
      '20261211.139'
    )
    assert.strictEqual(
      pickLatestTag(refs('release/2026-12-09', 'release/2026-12-12', 'voxl/0.4.1'), 'release/2026-12-09').version,
      'release/2026-12-12'
    )
  })

  it('lets a recorded pre-release move on to the stable release', () => {
    const tags = refs('v1.0.0-beta.2', 'v1.0.0-beta.10', 'v1.0.0', 'v0.9.0')
    assert.strictEqual(pickLatestTag(tags, '1.0.0-beta.2').version, '1.0.0')
    assert.strictEqual(pickLatestTag(refs('v1.0.0-beta.2', 'v1.0.0-beta.10'), '1.0.0-beta.2').version, '1.0.0-beta.10')
  })

  it('never crosses into another family whose NAME carries the different number', () => {
    const cases: Array<[string, string[], string]> = [
      ['x64-v1.5.0', ['x86-v1.0.0', 'x64-v1.5.0', 'x64-v1.6.0'], 'x64-v1.6.0'],
      ['win32-v1.5.0', ['win64-v1.4.0', 'win32-v1.5.0', 'win32-v1.6.0'], 'win32-v1.6.0'],
      ['python2-v1.0.0', ['python2-v1.0.0', 'python2-v1.0.1', 'python3-v0.1.0'], 'python2-v1.0.1'],
      ['qt5-2.1.0', ['qt5-2.1.0', 'qt5-2.2.0', 'qt6-0.9.0'], 'qt5-2.2.0'],
      ['sdk-v1/1.9.0', ['sdk-v1/1.9.0', 'sdk-v1/1.9.1', 'sdk-v2/0.1.0'], 'sdk-v1/1.9.1']
    ]
    for (const [recorded, tags, expected] of cases) {
      assert.strictEqual(pickLatestTag(refs(...tags), recorded).version, expected, recorded)
    }
  })

  it('sees X.Y.Z tags from an X.Y record and the other way round', () => {
    assert.strictEqual(pickLatestTag(refs('5.0', '5.0.1', '5.1', '5.1.1', '5.1.2'), '5.1').version, '5.1.2')
    assert.strictEqual(pickLatestTag(refs('5.1', '5.1.2', '5.2', '5.2.1'), '5.1').version, '5.2.1')
    assert.strictEqual(pickLatestTag(refs('v2.0', 'v2.0.1', 'v2.0.2'), '2.0').version, '2.0.2')
    assert.strictEqual(pickLatestTag(refs('jq-1.5', 'jq-1.7', 'jq-1.7.1', 'jq-1.8.1'), 'jq-1.7').version, 'jq-1.8.1')
    assert.strictEqual(pickLatestTag(refs('v25.0.1', 'v25.1'), '25.0.1').version, '25.1')
  })

  it('does not order dates written month-first — their numbers do not sort', () => {
    const tags = refs('release-12-25-2025', 'release-11-30-2026', 'release-12-09-2026')
    assert.strictEqual(pickLatestTag(tags, 'release-11-30-2026').version, null)
  })

  it('compares long numbers as digits, not as doubles', () => {
    const tags = refs('b-9007199254740993', 'b-9007199254740992')
    assert.strictEqual(pickLatestTag(tags, 'b-9007199254740992').version, 'b-9007199254740993')
  })

  it('returns null, not an empty string, for a lone tag named v', () => {
    assert.strictEqual(pickLatestTag(refs('v')).version, null)
  })

  it('falls back to plain versions when no tag has the recorded form', () => {
    assert.strictEqual(pickLatestTag(refs('v1.2.0', 'v1.3.0'), 'pkg@1.0.0').version, '1.3.0')
  })

  it('ignores a commit pin or a wordy name as a form', () => {
    assert.strictEqual(pickLatestTag(refs('v1.2.0', 'v1.3.0'), 'commit-abc1234').version, '1.3.0')
    assert.deepStrictEqual(pickLatestTag(refs('alpha', 'beta'), 'before-image'), { version: null, tagCount: 2 })
  })

  it('takes a single tag as the latest whatever it is called', () => {
    assert.deepStrictEqual(pickLatestTag(refs('before-image'), 'before-image'), {
      version: 'before-image',
      tagCount: 1
    })
  })
})

describe('getGitHubVersion — git fallback', () => {
  const BLOCKED = 'GitHub access to this repository is not enabled for this session'

  function blockApi(): void {
    globalThis.fetch = (async () => new Response(BLOCKED, { status: 403 })) as typeof fetch
  }

  function fakeGit(answers: { tags?: string | null; head?: string | null }): {
    git: GitTransport
    calls: string[]
  } {
    const calls: string[] = []
    const git: GitTransport = {
      async listRefs(repo, what) {
        calls.push(`${what}:${repo}`)
        return (what === 'tags' ? answers.tags : answers.head) ?? null
      },
      async readFirstFile() {
        return null
      },
      async listCommits() {
        return null
      }
    }
    return { git, calls }
  }

  it('reads the version from git tags when the API answers 403', async () => {
    blockApi()
    const { git, calls } = fakeGit({ tags: refs('v2.1.97', 'v2.1.98', 'v2.1.9') })
    setGitTransport(git)

    const result = await getGitHubVersion('anthropics/claude-code')

    assert.deepStrictEqual(result, {
      version: '2.1.98',
      publishedAt: null,
      error: null,
      fallback: { source: 'git', apiError: `HTTP 403: ${BLOCKED}` }
    })
    assert.deepStrictEqual(calls, ['tags:anthropics/claude-code'])
  })

  it('quotes a multi-line API error body as one line', async () => {
    globalThis.fetch = (async () =>
      new Response('{\n  "message": "Bad credentials",\n  "status": "401"\n}', { status: 401 })) as typeof fetch
    setGitTransport(fakeGit({ tags: refs('v1.0.0') }).git)

    const result = await getGitHubVersion('o/r')

    assert.strictEqual(result.fallback?.apiError, 'HTTP 401: { "message": "Bad credentials", "status": "401" }')
  })

  it('never touches git while the API answers', async () => {
    globalThis.fetch = (async () =>
      Response.json({ tag_name: 'v3.0.0', published_at: '2026-05-01T00:00:00Z' })) as typeof fetch
    const { git, calls } = fakeGit({ tags: refs('v9.9.9') })
    setGitTransport(git)

    const result = await getGitHubVersion('o/r')

    assert.deepStrictEqual(result, { version: '3.0.0', publishedAt: '2026-05-01T00:00:00Z', error: null })
    assert.deepStrictEqual(calls, [])
  })

  it('reports the API error unchanged when no git transport is installed', async () => {
    blockApi()

    const result = await getGitHubVersion('o/r')

    assert.deepStrictEqual(result, { version: null, publishedAt: null, error: `HTTP 403: ${BLOCKED}` })
  })

  it('falls back to commit-<sha> from HEAD when the repo has no tags', async () => {
    blockApi()
    const { git, calls } = fakeGit({ tags: '', head: `${'a1b2c3d4'.repeat(5)}\tHEAD\n` })
    setGitTransport(git)

    const result = await getGitHubVersion('o/r')

    assert.strictEqual(result.version, 'commit-a1b2c3d')
    assert.strictEqual(result.publishedAt, null)
    assert.ok(result.fallback)
    assert.deepStrictEqual(calls, ['tags:o/r', 'head:o/r'])
  })

  it('errors instead of guessing when tags exist but none is a plain version', async () => {
    blockApi()
    const { git, calls } = fakeGit({ tags: refs('pkg@1.2.3', 'pkg@1.3.0'), head: `${'a'.repeat(40)}\tHEAD\n` })
    setGitTransport(git)

    const result = await getGitHubVersion('o/r')

    assert.strictEqual(result.version, null)
    assert.match(result.error ?? '', /HTTP 403/)
    assert.match(result.error ?? '', /2 tags on o\/r, none a plain X\.Y\.Z/)
    // never reported as a commit pin: the API would have named a tag
    assert.deepStrictEqual(calls, ['tags:o/r'])
  })

  it('passes the recorded version on, so a prefixed line is found', async () => {
    blockApi()
    setGitTransport(fakeGit({ tags: refs('rust-v0.175.0', 'rust-v0.177.3', 'rust-v0.178.0-alpha.1') }).git)

    const blind = await getGitHubVersion('openai/codex')
    const guided = await getGitHubVersion('openai/codex', 'rust-v0.175.0')

    assert.strictEqual(blind.version, null)
    assert.match(blind.error ?? '', /none a plain X\.Y\.Z/)
    assert.strictEqual(guided.version, 'rust-v0.177.3')
  })

  it('keeps the API error when git cannot answer either', async () => {
    blockApi()
    const { git } = fakeGit({ tags: null })
    setGitTransport(git)

    const result = await getGitHubVersion('o/r')

    assert.deepStrictEqual(result, { version: null, publishedAt: null, error: `HTTP 403: ${BLOCKED}` })
  })

  it('stops trying git once three repos in a row got no answer from the API or git', async () => {
    globalThis.fetch = (async () => {
      throw new TypeError('fetch failed')
    }) as typeof fetch
    const { git, calls } = fakeGit({ tags: null })
    setGitTransport(git)

    for (const repo of ['o/one', 'o/two', 'o/three']) await getGitHubVersion(repo)
    const fourth = await getGitHubVersion('o/four')

    assert.deepStrictEqual(calls, ['tags:o/one', 'tags:o/two', 'tags:o/three'])
    assert.strictEqual(fourth.error, 'fetch failed')
  })

  it('never gives up on git after it has answered once — a dead repo is not a dead network', async () => {
    globalThis.fetch = (async () => {
      throw new TypeError('fetch failed')
    }) as typeof fetch
    const calls: string[] = []
    setGitTransport({
      async listRefs(repo) {
        calls.push(repo)
        return repo === 'o/alive' ? refs('v1.0.0') : null
      },
      async readFirstFile() {
        return null
      },
      async listCommits() {
        return null
      }
    })

    await getGitHubVersion('o/alive')
    for (const repo of ['o/dead1', 'o/dead2', 'o/dead3', 'o/dead4']) await getGitHubVersion(repo)
    const last = await getGitHubVersion('o/alive')

    assert.strictEqual(last.version, '1.0.0')
    assert.strictEqual(calls.length, 6)
  })

  it('keeps trying git per repo when the API answered — one blocked repo says nothing about the next', async () => {
    blockApi()
    const { git, calls } = fakeGit({ tags: null })
    setGitTransport(git)

    await getGitHubVersion('o/one')
    await getGitHubVersion('o/two')

    assert.deepStrictEqual(calls, ['tags:o/one', 'tags:o/two'])
  })
})
