// A JSON Schema checker for the result schemas Interlock's spawns declare, and
// the recovery of a result a host returned as text instead of as a structured
// value.
//
// Why it exists: `claude -p --json-schema` can report success and still drop
// `structured_output` (anthropics/claude-code#82258), with the result the agent
// wrote left in the envelope's `result` text. Such text is used only when it
// matches the spawn's schema here. Nothing guesses a shape the schema does not
// state.
//
// The subset is the one `lib/prompts/schemas.mjs` and `lib/findings.mjs` use:
// `type` (a name or a list of names), `required`, `properties`, `items`,
// `enum`, `additionalProperties`, `minimum`, `maximum`. A keyword outside that
// subset is a problem, never skipped, so a schema that gains a constraint this
// checker cannot enforce makes recovery refuse rather than accept on a check
// it did not make. Annotations (`description`, `title`, `$schema`, `default`,
// `examples`) constrain nothing and are ignored.
//
// Pure: no I/O, no imports.

const CHECKED = new Set([
  'type',
  'required',
  'properties',
  'items',
  'enum',
  'additionalProperties',
  'minimum',
  'maximum'
])
const ANNOTATIONS = new Set(['description', 'title', '$schema', 'default', 'examples'])

/** The most problems one check reports, so a large wrong value stays a short reason. */
const MAX_PROBLEMS = 10

const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)

function typeMatches(value, type) {
  switch (type) {
    case 'object':
      return isPlainObject(value)
    case 'array':
      return Array.isArray(value)
    case 'string':
      return typeof value === 'string'
    case 'boolean':
      return typeof value === 'boolean'
    case 'null':
      return value === null
    case 'number':
      return typeof value === 'number' && Number.isFinite(value)
    case 'integer':
      return Number.isInteger(value)
    default:
      return false
  }
}

function check(value, schema, path, problems) {
  if (problems.length >= MAX_PROBLEMS) return
  if (!isPlainObject(schema)) {
    problems.push(`${path}: the schema here is not an object`)
    return
  }
  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type]
    if (!types.some(t => typeMatches(value, t))) {
      problems.push(`${path}: expected ${types.join(' or ')}`)
      return
    }
  }
  if (Array.isArray(schema.enum) && !schema.enum.some(v => v === value)) {
    problems.push(`${path}: not one of ${schema.enum.map(v => JSON.stringify(v)).join(', ')}`)
  }
  if (typeof value === 'number') {
    if (typeof schema.minimum === 'number' && value < schema.minimum) problems.push(`${path}: below ${schema.minimum}`)
    if (typeof schema.maximum === 'number' && value > schema.maximum) problems.push(`${path}: above ${schema.maximum}`)
  }

  if (isPlainObject(value)) {
    const properties = isPlainObject(schema.properties) ? schema.properties : {}
    if (Array.isArray(schema.required)) {
      for (const key of schema.required) {
        if (!Object.prototype.hasOwnProperty.call(value, key)) problems.push(`${path}: missing ${key}`)
      }
    }
    for (const [key, child] of Object.entries(value)) {
      if (Object.prototype.hasOwnProperty.call(properties, key)) {
        check(child, properties[key], `${path}.${key}`, problems)
      } else if (schema.additionalProperties === false) {
        problems.push(`${path}: ${key} is not allowed`)
      } else if (isPlainObject(schema.additionalProperties)) {
        check(child, schema.additionalProperties, `${path}.${key}`, problems)
      }
    }
  }

  if (Array.isArray(value) && schema.items !== undefined) {
    value.forEach((item, i) => check(item, schema.items, `${path}[${i}]`, problems))
  }
}

/**
 * Every way `value` breaks `schema`, as short readable reasons. Empty means it
 * matches.
 *
 * @param {unknown} value
 * @param {object} schema
 * @returns {string[]}
 */
export function schemaProblems(value, schema) {
  // The whole schema first, so an unknown keyword refuses every value, not
  // only a value that happens to reach the node that holds it.
  const problems = unenforcedKeywords(schema)
  if (problems.length) return problems.slice(0, MAX_PROBLEMS)
  check(value, schema, '$', problems)
  return problems.slice(0, MAX_PROBLEMS)
}

/**
 * Every node of `schema` that holds a keyword this checker does not enforce,
 * or that is not a schema object at all: `properties`, `items` and
 * `additionalProperties` are walked whether or not a value would reach them,
 * so an optional property's keyword is reported even when the key is absent.
 * Empty means every constraint the schema states is one {@link schemaProblems}
 * checks.
 *
 * @param {unknown} schema
 * @returns {string[]}
 */
export function unenforcedKeywords(schema) {
  const problems = []
  walkSchema(schema, '$', problems)
  return problems.slice(0, MAX_PROBLEMS)
}

function walkSchema(schema, path, problems) {
  if (problems.length >= MAX_PROBLEMS) return
  if (!isPlainObject(schema)) {
    problems.push(`${path}: the schema here is not an object`)
    return
  }
  for (const keyword of Object.keys(schema)) {
    if (!CHECKED.has(keyword) && !ANNOTATIONS.has(keyword)) {
      problems.push(`${path}: the schema keyword ${keyword} is not one this checker enforces`)
    }
  }
  if (isPlainObject(schema.properties)) {
    for (const [key, child] of Object.entries(schema.properties)) walkSchema(child, `${path}.${key}`, problems)
  }
  if (schema.items !== undefined) walkSchema(schema.items, `${path}[]`, problems)
  if (isPlainObject(schema.additionalProperties)) walkSchema(schema.additionalProperties, `${path}.*`, problems)
}

/**
 * Every top-level `{ … }` in `text`, in order, each balanced and string-aware,
 * so a brace inside a JSON string does not end the scan early. Each comes with
 * the offset it starts at.
 */
function balancedObjects(text) {
  const found = []
  let depth = 0
  let start = -1
  let inString = false
  let escaped = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (inString) {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"' && depth > 0) inString = true
    else if (ch === '{') {
      if (depth === 0) start = i
      depth++
    } else if (ch === '}' && depth > 0) {
      depth--
      if (depth === 0) found.push({ at: start, text: text.slice(start, i + 1) })
    }
  }
  return found
}

/**
 * A result recovered from a host's result text, or the reason there is none.
 *
 * The candidates, in order: the whole text, then every fenced block and every
 * top-level object together, from the LAST in the text to the first. An agent
 * that wrote prose, a draft or an example before its result puts the result
 * last, so a fence early in the text never wins over an object after it: on a
 * schema that requires only a boolean, a draft `{"ok": true}` followed by the
 * final `{"ok": false}` is the final one. The first candidate in that order
 * that parses to an object AND matches `schema` is the result. A text with no
 * candidate that does is no result, and the reason names the first parsed
 * candidate's problems.
 *
 * @param {unknown} text    the envelope's `result`
 * @param {object} schema   the spawn's schema
 * @returns {{result: object|null, reason: string|null}}
 */
export function recoverSchemaResult(text, schema) {
  if (!isPlainObject(schema)) return { result: null, reason: 'the spawn declared no schema to check the text against' }
  if (typeof text !== 'string' || !text.trim()) return { result: null, reason: 'the result text was empty' }
  const trimmed = text.trim()
  const placed = balancedObjects(trimmed)
  for (const match of trimmed.matchAll(/```(?:json)?\s*\n([\s\S]*?)```/gi)) {
    placed.push({ at: match.index, text: match[1].trim() })
  }
  // Latest first; on a tie (cannot happen: a fence opens with backticks, an
  // object with a brace) the order is the sort's, which is stable.
  placed.sort((a, b) => b.at - a.at)
  const candidates = [trimmed, ...placed.map(p => p.text)]

  let firstProblem = null
  const seen = new Set()
  for (const candidate of candidates) {
    if (seen.has(candidate)) continue
    seen.add(candidate)
    let parsed
    try {
      parsed = JSON.parse(candidate)
    } catch {
      continue
    }
    if (!isPlainObject(parsed)) continue
    const problems = schemaProblems(parsed, schema)
    if (!problems.length) return { result: parsed, reason: null }
    if (firstProblem === null) firstProblem = `the result text did not match the schema: ${problems.join('; ')}`
  }
  return { result: null, reason: firstProblem || 'the result text held no JSON object' }
}
