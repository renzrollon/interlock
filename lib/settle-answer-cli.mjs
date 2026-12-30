// `interlock settle answer-comments | answer-cut | answer-reply`: the file reads and writes
// of the answer pass `/interlock:settle --answer` drives over a posted review (spec:
// review/posted-review-answer). The rules are `lib/settle-answer.mjs`'s; this module reads
// what it is handed and writes what it is told to, and starts no process and opens no
// connection: what git says of a path reaches `answer-cut` as text, through `--ignored`.
//
// Every refusal is exit 1 through `io.die`, with nothing on standard output and never the
// round's stop signal. `shared` is the settle family's own flag helpers, its fixer result
// shape check and its partition check, handed in by `settleCommand` so that nothing here
// imports lib/settle-cli.mjs.

import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

import { isObject } from './comment-parts.mjs'
import { LIMITS } from './limits.mjs'
import {
  STATUSES,
  answerRows,
  cutFindings,
  entryPaths,
  ignoreAnswers,
  listComments,
  renderAnswerReply,
  selectComments
} from './settle-answer.mjs'

const PLATFORM = 'github'

const reasonOf = err => (err && err.message) || String(err)
const asJson = value => JSON.stringify(value, null, 2) + '\n'
const asLines = lines => lines.map(line => `${line}\n`).join('')

/** The JSON in the file a flag names, or in standard input when `stdin` allows "-" for it. */
function readJson(io, root, flag, file, { stdin = false } = {}) {
  const piped = stdin && file === '-'
  let text
  try {
    text = piped ? io.readStdin() : readFileSync(resolve(root, file), 'utf8')
  } catch (err) {
    io.die(`--${flag} ${file} could not be read: ${reasonOf(err)}`)
  }
  try {
    return JSON.parse(text)
  } catch (err) {
    io.die(`--${flag} ${piped ? '(stdin)' : file} is not JSON: ${reasonOf(err)}`)
  }
}

function readObject(io, root, flag, file) {
  const value = readJson(io, root, flag, file)
  if (!isObject(value)) io.die(`--${flag} ${file} is not a JSON object`)
  return value
}

/**
 * Write every file to a temporary one beside its target, then rename them all, so a write
 * that fails leaves no half-written file. A target that is a directory is found before the
 * first rename, so it replaces none either. A rename that fails for another reason, after
 * every file was staged beside its target, can leave the targets before it replaced.
 */
function writeFiles(io, root, sub, files) {
  const staged = []
  let current
  try {
    for (const { path, text } of files) {
      current = path
      const at = resolve(root, path)
      mkdirSync(dirname(at), { recursive: true })
      const temporary = `${at}.${process.pid}.tmp`
      staged.push({ path, at, temporary })
      writeFileSync(temporary, text)
    }
    for (const { path, at } of staged) {
      current = path
      if (statSync(at, { throwIfNoEntry: false })?.isDirectory()) throw new Error('it is a directory')
    }
    for (const { path, at, temporary } of staged) {
      current = path
      renameSync(temporary, at)
    }
  } catch (err) {
    for (const { temporary } of staged) {
      try {
        rmSync(temporary, { force: true })
      } catch {
        // The refusal below is the thing to say; a temporary file that stays is harmless.
      }
    }
    io.die(`settle ${sub}: ${current} could not be written: ${reasonOf(err)}`)
  }
}

export function answerCommentsCommand(io, root, flags, json, shared) {
  const sub = 'answer-comments'
  const listing = shared.boolFlag(io, sub, flags, 'list')
  const refs = [].concat(flags.comment ?? [])
  if (listing) {
    const beside = ['comment', 'out', 'bodies'].find(key => flags[key] !== undefined)
    if (beside) io.die(`settle ${sub}: --list writes nothing, so it is not given with --${beside}\nusage: ${shared.usage(sub)}`)
  } else if (!refs.length || refs.some(ref => typeof ref !== 'string' || !ref.trim())) {
    io.die(`settle ${sub}: name a comment with --comment <ref>, or give --list\nusage: ${shared.usage(sub)}`)
  }
  shared.requireFlags(io, sub, flags, listing ? ['github'] : ['github', 'out', 'bodies'])
  const doc = readJson(io, root, 'github', shared.strFlag(flags, 'github'), { stdin: true })

  if (listing) {
    const { refusal, lines, comments } = listComments(doc)
    if (refusal) io.die(`settle ${sub}: ${refusal}`)
    io.emit(json, { platform: PLATFORM, comments }, asLines(lines))
    return
  }

  const { refusal, comments } = selectComments(doc, refs, shared.strFlag(flags, 'bodies'))
  if (refusal) io.die(`settle ${sub}: ${refusal}`)
  writeFiles(io, root, sub, [
    ...comments.map(c => ({ path: c.bodyPath, text: c.body })),
    { path: shared.strFlag(flags, 'out'), text: asJson({ platform: PLATFORM, comments }) }
  ])
  io.emit(
    json,
    { platform: PLATFORM, comments: comments.map(({ body, ...rest }) => rest) },
    asLines(comments.map(c => `${c.number}  ${c.author}  ${c.association}  ${c.chars} chars  ${c.bodyPath}`))
  )
}

/** Whether a value is a comment as `answer-comments --out` records it. */
const isRecordedComment = c => isObject(c) && ['number', 'body', 'bodyPath'].every(key => typeof c[key] === 'string')

/** `answer-cut --paths`: the files the findings name, NUL-ended, for `git check-ignore --stdin -z`. It cuts nothing. */
function answerPaths(io, root, flags, json, shared) {
  const sub = 'answer-cut'
  const beside = ['comments', 'head', 'out', 'ignored', 'all'].find(key => flags[key] !== undefined)
  if (beside) io.die(`settle ${sub}: --paths cuts nothing, so it is not given with --${beside}\nusage: ${shared.usage(sub)}`)
  shared.requireFlags(io, sub, flags, ['findings'])
  const { findings } = readObject(io, root, 'findings', shared.strFlag(flags, 'findings'))
  const paths = entryPaths(findings)
  io.emit(json, { paths }, paths.map(path => `${path}\0`).join(''))
}

/** Git's answers in the file `--ignored` names, or in standard input for "-"; null when the flag is absent. */
function readIgnored(io, root, sub, flags, shared) {
  if (flags.ignored === undefined) return null
  const file = shared.strFlag(flags, 'ignored')
  if (!file) io.die(`settle ${sub}: --ignored needs a file, or - for standard input\nusage: ${shared.usage(sub)}`)
  let text
  try {
    text = file === '-' ? io.readStdin() : readFileSync(resolve(root, file), 'utf8')
  } catch (err) {
    io.die(`--ignored ${file} could not be read: ${reasonOf(err)}`)
  }
  const { refusal, answers } = ignoreAnswers(text)
  if (refusal) io.die(`--ignored ${file === '-' ? '(stdin)' : file} ${refusal}`)
  return answers
}

export function answerCutCommand(io, root, flags, json, shared) {
  const sub = 'answer-cut'
  if (shared.boolFlag(io, sub, flags, 'paths')) return answerPaths(io, root, flags, json, shared)
  shared.requireFlags(io, sub, flags, ['comments', 'findings', 'head', 'out'])
  const all = shared.boolFlag(io, sub, flags, 'all')
  const head = shared.strFlag(flags, 'head')
  const ignored = readIgnored(io, root, sub, flags, shared)

  const commentsFile = shared.strFlag(flags, 'comments')
  const record = readObject(io, root, 'comments', commentsFile)
  if (!Array.isArray(record.comments) || !record.comments.every(isRecordedComment)) {
    io.die(`--comments ${commentsFile} is not the record "interlock settle answer-comments --out" writes`)
  }
  const findingsFile = shared.strFlag(flags, 'findings')
  const { findings } = readObject(io, root, 'findings', findingsFile)

  const cut = cutFindings(record, findings, { head, all, ignored })
  if (cut.refusal) io.die(`settle ${sub}: ${cut.refusal}`)
  writeFiles(io, root, sub, [{ path: shared.strFlag(flags, 'out'), text: asJson(cut.record) }])
  const { counts, words } = cut
  const lines = [...cut.lines, ...cut.targets]
  io.emit(json, { head, counts, words, lines }, asLines(lines))
}

export function answerReplyCommand(io, root, flags, json, shared) {
  const sub = 'answer-reply'
  shared.requireFlags(io, sub, flags, ['posted', 'head'])
  const head = shared.strFlag(flags, 'head')
  const posted = readObject(io, root, 'posted', shared.strFlag(flags, 'posted'))

  const optionalFile = flag => {
    if (flags[flag] === undefined) return null
    const file = shared.strFlag(flags, flag)
    if (!file) io.die(`settle ${sub}: --${flag} needs a file\nusage: ${shared.usage(sub)}`)
    return file
  }
  const briefFile = optionalFile('brief')
  const resultFile = optionalFile('result')
  const brief = briefFile ? readObject(io, root, 'brief', briefFile) : undefined
  // An answer pass runs the first round only.
  const result = resultFile ? shared.readFixerResult(io, root, resultFile, 1) : undefined

  const { refusal, round, rows } = answerRows(posted, { head, brief, result })
  if (refusal) io.die(`settle ${sub}: ${refusal}`)
  if (brief) {
    const ids = brief.findings
    if (!Array.isArray(ids) || !ids.length || !ids.every(id => typeof id === 'string' && id.trim())) {
      io.die(`--brief ${briefFile}: "findings" must be a non-empty array of the finding ids the round briefed`)
    }
    shared.checkPartition(io, resultFile, [...new Set(ids)], result, 1)
  }

  const { text, dropped, shortened } = renderAnswerReply({ head, posted, round, rows, bound: LIMITS.maxAnswerReplyChars })
  io.emit(
    json,
    {
      head,
      startHead: posted.head,
      round,
      comments: [].concat(posted.comments ?? []).map(c => c.number),
      rows,
      counts: Object.fromEntries(STATUSES.map(status => [status, rows.filter(r => r.status === status).length])),
      dropped,
      shortened
    },
    text
  )
}
