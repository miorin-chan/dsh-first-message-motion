import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  advance, canCatchUp, CATCH_UP_MS, catchUp, FLIGHT_MS, landed, progressOf, ramp, settle, TAKEOFF,
} from '../lib/motion.js'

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

test('the move leaves gently and does not crawl at the end', () => {
  const at = (ms: number) => settle(ms / FLIGHT_MS)
  assert.ok(at(1000 / 60) < 0.02, 'the first moving frame barely leaves the source')
  assert.ok(at(FLIGHT_MS - 100) < 0.98, 'the last tenth of a second still moves visibly')
})

test('a ramp covers exactly its range', () => {
  assert.equal(ramp(0.2, 0.7, 0.2), 0)
  assert.equal(ramp(0.2, 0.7, 0.7), 1)
})

test('a blocked frame advances the clock by a bounded step', () => {
  const clock = { elapsed: 10, total: 30 }
  assert.deepEqual(advance(clock, 16), { elapsed: 26, total: 46 })
  assert.deepEqual(advance(clock, 900), { elapsed: 44, total: 64 })
  assert.deepEqual(advance(clock, -5), clock)
})

test('late jumps get time to be worked off, but cannot hold the flight open', () => {
  assert.deepEqual(catchUp(TAKEOFF), TAKEOFF, 'an early jump has the whole flight')
  let clock = TAKEOFF
  let steps = 0
  for (; !landed(clock); steps++) {
    clock = advance(clock, 16)
    // A streaming reply moves the message on every frame.
    if (canCatchUp(clock)) clock = catchUp(clock)
    assert.ok(steps < 100)
  }
  assert.equal(progressOf(clock), 1)
  assert.ok(clock.total >= FLIGHT_MS && clock.total <= FLIGHT_MS + CATCH_UP_MS + 32, `ended after ${clock.total}`)
})
