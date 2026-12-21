/** Pure geometry and timing for one flight; the client measures and paints. */

export interface Box {
  readonly left: number
  readonly top: number
  readonly width: number
  readonly height: number
}

/** Duration of the visible move, in milliseconds. */
export const FLIGHT_MS = 420
/** How long a flight may hold at its source while the target message is not rendered yet. */
export const HOLD_MS = 1500
/** Longest step one frame may advance: mounting the chat can block the main thread, and a jump would hide the move. */
const MAX_STEP_MS = 34
/** Decay of the critically damped response. */
const DAMPING = 8
const RESPONSE_END = 1 - (1 + DAMPING) * Math.exp(-DAMPING)

export const clamp01 = (value: number): number => Math.min(1, Math.max(0, value))
export const mix = (from: number, to: number, amount: number): number => from + (to - from) * amount

/** Critically damped response from 0 to 1: it starts at rest, moves early, and settles without overshoot. */
export function settle(time: number): number {
  const t = clamp01(time) * DAMPING
  return clamp01((1 - (1 + t) * Math.exp(-t)) / RESPONSE_END)
}

/** Smooth 0..1 ramp between two progress values. */
export function ramp(from: number, to: number, value: number): number {
  const t = clamp01((value - from) / (to - from))
  return t * t * (3 - 2 * t)
}

export function mixBox(from: Box, to: Box, amount: number): Box {
  return {
    left: mix(from.left, to.left, amount),
    top: mix(from.top, to.top, amount),
    width: mix(from.width, to.width, amount),
    height: mix(from.height, to.height, amount),
  }
}

/** Advance the flight clock by one frame. */
export const advance = (elapsed: number, frameMs: number): number =>
  elapsed + Math.min(MAX_STEP_MS, Math.max(0, frameMs))
