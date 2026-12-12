/**
 * Git transport tests — a fake exec stands in for git; nothing is spawned
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { createGitTransport, type GitExec } from '../skills/radar/scripts/git.ts'

function fakeExec(answer: (args: string[]) => { ok: boolean; stdout: string }): {
  exec: GitExec
  calls: string[][]
} {
  const calls: string[][] = []
  const exec: GitExec = async args => {
    calls.push(args)
    return answer(args)
  }
  return { exec, calls }
}

describe('git transport — listRefs', () => {
  it('lists tags with ls-remote, the repo as one URL argument', async () => {
    const { exec, calls } = fakeExec(() => ({ ok: true, stdout: 'abc\trefs/tags/v1.0.0\n' }))

    const out = await createGitTransport(exec).listRefs('o/r', 'tags')

    assert.strictEqual(out, 'abc\trefs/tags/v1.0.0\n')
    assert.deepStrictEqual(calls, [['ls-remote', '--tags', '--refs', 'https://github.com/o/r.git']])
  })

  it('asks for HEAD when the repo has no tags to offer', async () => {
    const { exec, calls } = fakeExec(() => ({ ok: true, stdout: 'abc\tHEAD\n' }))

    await createGitTransport(exec).listRefs('o/r', 'head')

    assert.deepStrictEqual(calls, [['ls-remote', 'https://github.com/o/r.git', 'HEAD']])
  })

  it('returns null when git fails (missing, timeout, unknown repo)', async () => {
    const { exec } = fakeExec(() => ({ ok: false, stdout: '' }))

    assert.strictEqual(await createGitTransport(exec).listRefs('o/r', 'tags'), null)
  })

  it('never runs git for a value that is not owner/repo', async () => {
    const { exec, calls } = fakeExec(() => ({ ok: true, stdout: '' }))
    const git = createGitTransport(exec)

    for (const bad of ['--upload-pack=x', 'o/r/extra', 'o/r --flag', 'o', '../r', 'o/r;id']) {
      assert.strictEqual(await git.listRefs(bad, 'tags'), null, bad)
      assert.strictEqual(await git.readFirstFile(bad, ['CHANGELOG.md']), null, bad)
    }
    assert.deepStrictEqual(calls, [])
  })
})

describe('git transport — readFirstFile', () => {
  it('makes one blobless clone, returns the first path that exists, removes the clone', async () => {
    let cloneDir = ''
    const { exec, calls } = fakeExec(args => {
      if (args[0] === 'clone') {
        cloneDir = args[args.length - 1]
        return { ok: true, stdout: '' }
      }
      return args[3] === 'HEAD:CHANGES.md'
        ? { ok: true, stdout: '## 1.0.0\n- first\n' }
        : { ok: false, stdout: '' }
    })

    const file = await createGitTransport(exec).readFirstFile('o/r', ['CHANGELOG.md', 'CHANGES.md'])

    assert.deepStrictEqual(file, { path: 'CHANGES.md', text: '## 1.0.0\n- first\n' })
    assert.deepStrictEqual(calls[0].slice(0, 7), [
      'clone', '--depth', '1', '--filter=blob:none', '--no-checkout', '--quiet', 'https://github.com/o/r.git'
    ])
    assert.deepStrictEqual(calls.slice(1), [
      ['-C', cloneDir, 'show', 'HEAD:CHANGELOG.md'],
      ['-C', cloneDir, 'show', 'HEAD:CHANGES.md']
    ])
    assert.strictEqual(existsSync(cloneDir), false)
  })

  it('returns null and still cleans up when the clone fails', async () => {
    let cloneDir = ''
    const { exec, calls } = fakeExec(args => {
      cloneDir = args[args.length - 1]
      return { ok: false, stdout: '' }
    })

    assert.strictEqual(await createGitTransport(exec).readFirstFile('o/r', ['CHANGELOG.md']), null)
    assert.strictEqual(calls.length, 1)
    assert.strictEqual(existsSync(cloneDir), false)
  })
})

describe('git transport — listCommits', () => {
  const LINE = 'a'.repeat(40) + '\t2026-12-01T00:00:00Z\tfix: one\n'
  const BASE = ['clone', '--bare', '--quiet', '--filter=tree:0', '--no-tags', '--single-branch']

  it('cuts the clone at the tag and logs what is after it', async () => {
    const { exec, calls } = fakeExec(args => ({ ok: true, stdout: args[0] === 'clone' ? '' : LINE }))

    const log = await createGitTransport(exec).listCommits('o/r', { tag: 'v1.2.0' }, 301)

    assert.strictEqual(log, LINE)
    assert.strictEqual(calls.length, 2)
    assert.deepStrictEqual(calls[0].slice(0, 7), [...BASE, '--shallow-exclude=v1.2.0'])
    assert.deepStrictEqual(calls[1].slice(2), ['log', '--max-count=301', '--format=%H%x09%cI%x09%s', 'HEAD'])
    assert.strictEqual(existsSync(calls[1][1]), false)
  })

  it('asks git for <commit>..HEAD on a commit anchor, not for the lines above it', async () => {
    const { exec, calls } = fakeExec(args => ({ ok: true, stdout: args[0] === 'clone' ? '' : LINE }))

    await createGitTransport(exec).listCommits('o/r', { commit: 'e0c5abc' }, 301)

    assert.deepStrictEqual(calls[0].slice(6, 8), ['--depth', '301'])
    assert.strictEqual(calls[1][calls[1].length - 1], 'e0c5abc..HEAD')
  })

  it('returns null when the commit anchor is not in the clone', async () => {
    const { exec } = fakeExec(args => ({ ok: args[0] === 'clone', stdout: '' }))

    assert.strictEqual(await createGitTransport(exec).listCommits('o/r', { commit: 'e0c5abc' }, 301), null)
  })

  it('takes the newest commits by depth when there is no anchor', async () => {
    const { exec, calls } = fakeExec(() => ({ ok: true, stdout: '' }))

    await createGitTransport(exec).listCommits('o/r', null, 10)

    assert.deepStrictEqual(calls[0].slice(6, 8), ['--depth', '10'])
    assert.strictEqual(calls[1][calls[1].length - 1], 'HEAD')
  })

  it('returns null when the clone fails, and never passes an anchor that could be read as an option', async () => {
    const { exec, calls } = fakeExec(() => ({ ok: false, stdout: '' }))
    const git = createGitTransport(exec)

    assert.strictEqual(await git.listCommits('o/r', { tag: 'v9.9.9' }, 10), null)
    assert.strictEqual(calls.length, 1)
    for (const tag of ['--upload-pack=x', 'a b', '$(id)']) {
      assert.strictEqual(await git.listCommits('o/r', { tag }, 10), null)
    }
    for (const commit of ['--all', 'abc', 'HEAD', 'e0c5abc..x']) {
      assert.strictEqual(await git.listCommits('o/r', { commit }, 10), null)
    }
    assert.strictEqual(calls.length, 1)
  })
})
