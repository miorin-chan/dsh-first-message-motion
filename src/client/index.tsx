/**
 * Browser half of `dsh-first-message-motion`.
 *
 * Two slot entries share one flight deck. The probe sits in the composer card: it captures the card when a
 * blank Session starts sending, and lands the flight once the Host accepted that message. The layer sits in
 * the shell overlay and hosts the moving stand-in. `service.ts` offers the same flight to other home pages.
 * See `flight.ts` for the DSH markers this depends on.
 */
import { useLayoutEffect, useRef } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { createFlightDeck, type Flight, type FlightDeck } from './flight.js'
import { createService, SERVICE } from './service.js'

const ID = 'dsh-first-message-motion'
const PROBE_SLOT = 'conversation.input.overlay'
const LAYER_SLOT = 'shell.overlay'
const CARD = '[data-composer-card]'
const HOME = '[data-conversation-variant="main"][data-content-phase="hero"]'

const STYLES = `
.dsh-fmm-layer { position: absolute; inset: 0; overflow: hidden; pointer-events: none !important; }
.dsh-fmm-box { position: absolute; left: 0; top: 0; contain: layout style; will-change: transform, width, height; }
.dsh-fmm-box::before { content: ''; position: absolute; inset: 0; border-radius: inherit;
  box-shadow: var(--dsh-fmm-shadow); opacity: var(--dsh-fmm-shadow-opacity); }
.dsh-fmm-words { position: absolute; inset: 0; overflow: hidden; border-radius: inherit; }
.dsh-fmm-text { position: absolute; left: 0; top: 0; }
`

export const inject = ['slots']

function FlightLayer({ deck }: { readonly deck: FlightDeck }) {
  const layer = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => layer.current === null ? undefined : deck.attach(layer.current), [deck])
  return (
    <>
      <style>{STYLES}</style>
      <div ref={layer} className="dsh-fmm-layer" aria-hidden inert />
    </>
  )
}

type ProbeProps = PropsRuntime<typeof PROBE_SLOT> & { readonly deck: FlightDeck }

function SendProbe({ deck, sessionId, useSession, useInput }: ProbeProps) {
  const anchor = useRef<HTMLSpanElement>(null)
  const flight = useRef<Flight | undefined>(undefined)
  const blank = useSession(session => session.blank)
  const sending = useInput(input => input.phase === 'sending')
  // Only an accepted message that opens a Turn has this echo; slash commands and failed sends have none.
  const accepted = useSession(session => session.pendingSubmissions.some(item => item.placement === 'transcript'))

  useLayoutEffect(() => {
    if (!sending || !blank) return
    const card = anchor.current?.closest<HTMLElement>(CARD)
    flight.current = card?.closest(HOME) ? deck.begin(card) : undefined
  }, [deck, sending, blank])

  useLayoutEffect(() => {
    if (blank || !accepted) return
    flight.current?.land(sessionId)
    flight.current = undefined
  }, [blank, accepted, sessionId])

  return <span ref={anchor} hidden />
}

export function apply(ctx: Context): void {
  const deck = createFlightDeck()
  ctx.effect(() => () => { deck.dispose() }, `${ID}: flight`)
  ctx.effect(() => ctx.provide(SERVICE, createService(deck)), `${ID}: service`)
  ctx.effect(() => ctx.slots.inject(LAYER_SLOT, () => ctx.slots.register({
    name: LAYER_SLOT, id: ID,
  }, () => <FlightLayer deck={deck} />)), `${ID}: layer`)
  ctx.effect(() => ctx.slots.inject(PROBE_SLOT, () => ctx.slots.register({
    name: PROBE_SLOT, id: ID,
  }, props => <SendProbe {...props} deck={deck} />)), `${ID}: probe`)
}
