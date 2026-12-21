/**
 * Public contract for other plugins whose own home page opens a DSH conversation.
 *
 * The service exists only while this plugin runs. Callers look it up as an optional service, check `version`
 * structurally, and need no dependency on this package.
 */
import type { FlightDeck } from './flight.js'

export const SERVICE = 'firstMessageMotion'

export interface FirstMessageMotionRequest {
  /** The input card on the caller's home page. */
  readonly card: HTMLElement
  /** The `textarea` or contenteditable element inside the card that still holds the sent text. */
  readonly field: HTMLElement
  /** The DSH Session whose first message receives the card. */
  readonly sessionId: string
}

export interface FirstMessageMotion {
  readonly version: 1
  /**
   * Lift the card now and carry it to the Session's first message once the conversation shows it.
   * Call it when the message is accepted, before clearing the field, then open the Session.
   * Nothing moves when motion is reduced, the field is empty, or the message does not appear in time.
   * @returns cancels the flight; call it when the Session will not be opened.
   */
  fly(request: FirstMessageMotionRequest): () => void
}

export const createService = (deck: FlightDeck): FirstMessageMotion => ({
  version: 1,
  fly({ card, field, sessionId }) {
    const flight = deck.begin(card, field)
    flight?.land(sessionId)
    return () => { flight?.cancel() }
  },
})
