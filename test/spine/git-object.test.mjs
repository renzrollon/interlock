// `fileAtCommit(read, commit, path)` over real repositories (change settle-tester-proof, task 5.15).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { fileAtCommit } from '../../lib/git-object.mjs'

const ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid'
}

for (const format of ['sha1', 'sha256']) {
  test(`git object: a file is read as the commit holds it, ${format}`, t => {
    const root = mkdtempSync(join(tmpdir(), 'interlock-git-object-'))
    t.after(() => rmSync(root, { recursive: true, force: true }))
    const git = (...args) => execFileSync('git', args, { cwd: root, env: ENV, maxBuffer: 1 << 26 })
    git('init', '-q', '-b', 'main', `--object-format=${format}`)
    mkdirSync(join(root, 'a dir/deep'), { recursive: true })
    const body = Buffer.from([0, 10, 255, 32, 0])
    writeFileSync(join(root, 'a dir/deep/a file'), body)
    writeFileSync(join(root, 'top'), 'top\n')
    symlinkSync('a dir', join(root, 'link'))
    git('add', '-A')
    git('commit', '-q', '-m', 'a commit\n\ntree 0000')
    const commit = git('rev-parse', 'HEAD').toString().trim()
    const read = (type, id) => git('cat-file', type, id)
    assert.deepEqual(fileAtCommit(read, commit, 'a dir/deep/a file'), body)
    assert.equal(fileAtCommit(read, commit, 'top').toString(), 'top\n')
    for (const none of ['a dir', 'a dir/none', 'none/deep', 'top/below', 'link/deep/a file']) assert.equal(fileAtCommit(read, commit, none), null, none)
    // One byte of any object on the way, and it is named.
    for (const kind of ['commit', 'tree', 'blob']) {
      const bent = (type, id) => (type === kind ? Buffer.concat([read(type, id), Buffer.from(' ')]) : read(type, id))
      assert.throws(() => fileAtCommit(bent, commit, 'a dir/deep/a file'), new RegExp(`^Error: ${kind} [0-9a-f]+$`))
    }
  })
}
