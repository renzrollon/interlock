// The schema checker and the text recovery the claude adapter uses when a
// success envelope carries no structured_output (anthropics/claude-code#82258).

import { test } from 'node:test'
import assert from 'node:assert/strict'

import { schemaProblems, recoverSchemaResult } from '../../lib/schema-check.mjs'
import { SCHEMAS, LANE_SCHEMA, VERIFY_RESULT_SCHEMA } from '../../lib/prompts/schemas.mjs'
import { FINDING_SCHEMA, VERDICT_SCHEMA } from '../../lib/findings.mjs'

test('schemaProblems: every schema Interlock declares uses only keywords the checker enforces', () => {
  // A keyword the checker cannot enforce is reported as a problem, so a schema
  // that gained one would make every recovery refuse. Pin that none has.
  for (const [name, schema] of Object.entries({ ...SCHEMAS, FINDING_SCHEMA, VERDICT_SCHEMA })) {
    const problems = schemaProblems({}, schema).filter(p => /not one this checker enforces|not an object/.test(p))
    assert.deepEqual(problems, [], `${name}`)
  }
})

test('schemaProblems: types, required, nested items, enum and bounds', () => {
  const lane = { tasks: [{ id: '1.1', outcome: 'ok', handoff: { taskId: '1.1', status: 'ok', summary: 's', next: 'n', blocker: null } }] }
  assert.deepEqual(schemaProblems(lane, LANE_SCHEMA), [])
  assert.deepEqual(schemaProblems({}, LANE_SCHEMA), ['$: missing tasks'])
  assert.deepEqual(schemaProblems({ tasks: [{ id: 1, outcome: 'ok' }] }, LANE_SCHEMA), ['$.tasks[0].id: expected string'])
  assert.deepEqual(schemaProblems({ results: [{ kind: 'unit', exitCode: 0.5 }] }, VERIFY_RESULT_SCHEMA), ['$.results[0].exitCode: expected integer'])
  assert.deepEqual(schemaProblems([], LANE_SCHEMA), ['$: expected object'])
  assert.deepEqual(schemaProblems('b', { enum: ['a'] }), ['$: not one of "a"'])
  assert.deepEqual(schemaProblems(5, { type: 'integer', minimum: 6 }), ['$: below 6'])
  assert.deepEqual(schemaProblems({ x: 1 }, { type: 'object', additionalProperties: false }), ['$: x is not allowed'])
  assert.deepEqual(schemaProblems('x', { type: 'string', pattern: '^x$' }), ['$: the schema keyword pattern is not one this checker enforces'])
})

test('recoverSchemaResult: the whole text, a fenced block, or the last object, and only on a match', () => {
  const schema = { type: 'object', required: ['ok'], properties: { ok: { type: 'boolean' } } }
  assert.deepEqual(recoverSchemaResult('{"ok": true}', schema), { result: { ok: true }, reason: null })
  assert.deepEqual(recoverSchemaResult('Done.\n```json\n{"ok": false}\n```\n', schema).result, { ok: false })
  // Prose with an example object first and the result last: the last one wins.
  assert.deepEqual(
    recoverSchemaResult('I read {"note": "a } inside a string"} and then:\n{"ok": true, "detail": "{x}"}', schema).result,
    { ok: true, detail: '{x}' }
  )
  const prose = recoverSchemaResult('Exit code: 0. 48 tests, 48 pass.', schema)
  assert.equal(prose.result, null)
  assert.equal(prose.reason, 'the result text held no JSON object')
  const wrong = recoverSchemaResult('{"ok": "yes"}', schema)
  assert.equal(wrong.result, null)
  assert.match(wrong.reason, /did not match the schema: \$\.ok: expected boolean/)
  assert.equal(recoverSchemaResult('', schema).result, null)
  assert.equal(recoverSchemaResult('{"ok": true}', null).result, null, 'no schema, no recovery')
})
