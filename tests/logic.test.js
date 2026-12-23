const test = require('node:test')
const assert = require('node:assert/strict')
const F = require('../ui/logic.js')
test('CSV quoted fields, multiline and header', () => {
  assert.deepEqual(F.parse('q.csv', 'pregunta,respuesta\r\n"a,b","c""d\nef"\n'), [
    { q: 'a,b', a: 'c"d\nef' },
  ])
  assert.throws(() => F.parse('a.csv', 's,"test'))
  assert.throws(() => F.parse('a.csv', 'q,a'))
})
test('JSONL and TXT pairs', () => {
  assert.equal(F.parse('d.jsonl', '{"prompt":"ok","completion":"yes"}\n{"q":"a","a":"b"}').length, 2)
  assert.equal(F.parse('a.txt', 'q\na\n\nb\nc').length, 2)
  assert.equal(F.parse('d.txt', 'a\tb\nc\td')[1].a, 'd')
  assert.throws(() => F.parse('a.jsonl', '{}\n'))
  assert.throws(() => F.parse('a.txt', 'q\n\nb'))
  assert.equal(
    F.parse(
      'a.jsonl',
      '{"messages":[{"role":"user","content":"A"},{"role":"assistant","content":"B"}]}',
    )[0].a,
    'B',
  )
  assert.equal(
    F.stats([
      { q: 'q', a: 'a' },
      { q: 'q', a: 'a' },
    ]).dupes,
    1,
  )
})
test('Effort priority, sampling overrides and fallback', () => {
  const state = { prefs: {}, scale: F.defaults(), effort: 3 }
  const m = { id: 'test', thinking: true }
  assert.equal(F.config(state, m).budget, 1536)
  state.prefs.test = { effort: 1, tuning: { 1: { temp: 0.22 } } }
  assert.equal(F.config(state, m).temp, 0.22)
  assert.equal(F.config(state, m, { effort: 0 }).budget, 0)
  assert.equal(F.config(state, m, { effort: 4 }).max, 6144)
  assert.equal(F.config(state, { ...m, thinking: false }).budget, 0)
  assert.throws(() => F.validateScale([{ max: 2, budget: 4 }]))
  assert.equal(F.validateScale(F.defaults()).length, 5)
})
test('Memory warnings depend on device and batch', () => {
  const h = { mode: 'lora', batch: 4, rank: 8 }
  assert.equal(F.estimate({ params: 7e9 }, h, 4096, { ram: 1e9, dedicated: 8e9 }).warning, true)
  assert.equal(
    F.estimate({ size: 1e8, params: 1e8 }, { ...h, mode: 'lite' }, 512, { ram: 4e9 }).warning,
    false,
  )
})
