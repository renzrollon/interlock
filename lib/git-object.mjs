// A file as a commit holds it, with every object on the way held to its id.
//
// Git reads an object's file without that check: `git show <commit>:<path>` prints whatever the
// file of the blob holds. The code of a sandboxed step can write there, and what is read here
// decides what leaves the sandbox (change settle-tester-proof, design D16).
//
// Pure: `read(type, id) -> Buffer` is handed in.

import { createHash } from 'node:crypto'

function objectOf(read, type, id) {
  const bytes = read(type, id)
  const named = createHash(id.length === 64 ? 'sha256' : 'sha1').update(`${type} ${bytes.length}\0`).update(bytes).digest('hex')
  if (named !== id) throw new Error(`${type} ${id}`)
  return bytes
}

/** The entry called `name` of a tree object: `<mode> <name>\0<id>`, one after another. */
function entryOf(tree, name, idBytes) {
  for (let at = 0; at < tree.length; ) {
    const end = tree.indexOf(0, at)
    if (end === -1) return null
    const [mode, ...rest] = tree.toString('utf8', at, end).split(' ')
    const next = end + 1 + idBytes
    if (rest.join(' ') === name) return { directory: mode === '40000', id: tree.toString('hex', end + 1, next) }
    at = next
  }
  return null
}

/** The file's bytes, or null when the commit holds no file there. Throws with the object that is not what its id names. */
export function fileAtCommit(read, commit, path) {
  let id = /^tree ([0-9a-f]+)$/m.exec(objectOf(read, 'commit', commit).toString('latin1'))?.[1]
  if (!id) return null
  const parts = path.split('/')
  const file = parts.pop()
  for (const name of parts) {
    const entry = entryOf(objectOf(read, 'tree', id), name, commit.length / 2)
    if (!entry?.directory) return null
    id = entry.id
  }
  const entry = entryOf(objectOf(read, 'tree', id), file, commit.length / 2)
  return entry && !entry.directory ? objectOf(read, 'blob', entry.id) : null
}
