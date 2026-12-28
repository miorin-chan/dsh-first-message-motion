/** Pure geometry and timing for one flight; the client measures and paints. */

export interface Box {
  readonly left: number
  readonly top: number
  readonly width: number
  readonly height: number
}

/** Duration of the visible move, in milliseconds. */
export const FLIGHT_MS = 400
/** How long a flight may hold at its source while the target message is not rendered yet. */
export const HOLD_MS = 1500
/** Time left, at least, to work off a jump of the target. */
export const CATCH_UP_MS = 200
/** Longest step one frame may advance: mounting the chat can block the main thread, and a jump would hide the move. */
const MAX_STEP_MS = 34

export const clamp01 = (value: number): number => Math.min(1, Math.max(0, value))
export const mix = (from: number, to: number, amount: number): number => from + (to - from) * amount

/**
 * Response from 0 to 1 that starts and ends at rest. It moves fastest after a third of the time, then slows
 * down without the long, barely visible crawl of an exponential decay.
 */
export function settle(time: number): number {
  const left = 1 - clamp01(time)
  return 1 - left ** 3 * (4 - 3 * left)
}

/** Smooth 0..1 ramp between two progress values. */
export function ramp(from: number, to: number, value: number): number {
  const t = clamp01((value - from) / (to - from))
  return t * t * (3 - 2 * t)
}

/** Combine two boxes side by side. */
export const mapBox = (a: Box, b: Box, combine: (a: number, b: number) => number): Box => ({
  left: combine(a.left, b.left),
  top: combine(a.top, b.top),
  width: combine(a.width, b.width),
  height: combine(a.height, b.height),
})

/**
 * Time of one flight. `elapsed` drives the curve and `total` is the time since takeoff; they differ once a
 * late jump has wound the curve back.
 */
export interface Clock {
  readonly elapsed: number
  readonly total: number
}

export const TAKEOFF: Clock = { elapsed: 0, total: 0 }

/** Advance the flight clock by one frame. */
export function advance({ elapsed, total }: Clock, frameMs: number): Clock {
  const step = Math.min(MAX_STEP_MS, Math.max(0, frameMs))
  return { elapsed: Math.min(FLIGHT_MS, elapsed + step), total: total + step }
}

/** Whether a jump of the target can still be worked off. The limit keeps a streaming reply from holding the flight open. */
export const canCatchUp = ({ total }: Clock): boolean => total < FLIGHT_MS

/** Wind the curve back far enough to work off a jump that came late in the flight. */
export const catchUp = (clock: Clock): Clock =>
  ({ ...clock, elapsed: Math.min(clock.elapsed, FLIGHT_MS - CATCH_UP_MS) })

export const progressOf = ({ elapsed }: Clock): number => settle(elapsed / FLIGHT_MS)
export const landed = ({ elapsed }: Clock): boolean => elapsed >= FLIGHT_MS
