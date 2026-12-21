import assert from 'node:assert/strict'
import { test } from 'node:test'
import { advance, mixBox, ramp, settle } from '../lib/motion.js'

test('the response runs from 0 to 1 without reversing or overshooting', () => {
  const samples = Array.from({ length: 101 }, (_, index) => settle(index / 100))
  assert.equal(samples[0], 0)
  assert.equal(samples[100], 1)
  for (const [index, value] of samples.entries()) {
    assert.ok(value <= 1)
    if (index > 0) assert.ok(value >= samples[index - 1])
  }
  assert.equal(settle(-1), 0)
  assert.equal(settle(2), 1)
})

test('a box starts at its source and ends on its target', () => {
  const from = { left: 300, top: 400, width: 700, height: 120 }
  const to = { left: 860, top: 90, width: 180, height: 42 }
  assert.deepEqual(mixBox(from, to, 0), from)
  assert.deepEqual(mixBox(from, to, 1), to)
  assert.equal(ramp(0.2, 0.7, 0.2), 0)
  assert.equal(ramp(0.2, 0.7, 0.7), 1)
})

test('a blocked frame advances the clock by a bounded step', () => {
  assert.equal(advance(10, 16), 26)
  assert.equal(advance(10, 900), 44)
  assert.equal(advance(10, -5), 10)
})
