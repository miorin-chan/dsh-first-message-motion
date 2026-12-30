/**
 * Browser half of `dsh-first-message-motion`.
 *
 * Two slot entries share one flight deck. The probe sits in the composer card: it captures the card when a
 * message starts sending, and lands the flight once the Host accepted that message. The layer sits in the
 * shell overlay and hosts the moving stand-in. `service.ts` offers the same flight to other home pages.
 * See `flight.ts` for the DSH markers this depends on.
 */
import { useLayoutEffect, useRef } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { PendingSubmission } from '@deepseek-ai/dsh-api-session-controller/client'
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
const MAIN = '[data-conversation-variant="main"]'

declare module '@deepseek-ai/cordis' {
  interface Context {
    mobileComposerCollapse: { readonly version: number }
  }
}

const STYLES = `
.dsh-fmm-layer { position: absolute; inset: 0; overflow: hidden; pointer-events: none !important; }
.dsh-fmm-box { position: absolute; left: 0; top: 0; contain: layout style; will-change: transform, width, height; }
.dsh-fmm-box::before { content: ''; position: absolute; inset: 0; border-radius: inherit;
  box-shadow: var(--dsh-fmm-shadow); opacity: var(--dsh-fmm-shadow-opacity); }
.dsh-fmm-surface { position: absolute; inset: 0; border-radius: inherit; }
.dsh-fmm-words { position: absolute; inset: 0; overflow: hidden; border-radius: inherit; }
.dsh-fmm-text { position: absolute; left: 0; top: 0; }
.dsh-fmm-chrome { position: absolute; pointer-events: none !important; will-change: opacity; }
.dsh-fmm-chrome * { pointer-events: none !important; }
`

export const inject = ['slots'] satisfies (keyof Context)[]
type PluginContext = Pick<Context, (typeof inject)[number] | 'effect' | 'get' | 'provide'>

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
  const capture = useRef<{
    readonly flight: Flight
    readonly before: ReadonlySet<PendingSubmission['requestId']>
  } | undefined>(undefined)
  // A rejected send retains the draft. A cleared editor may precede the inbox notification.
  const inputState = useInput(input => input.phase === 'sending' ? 'sending' : input.draft === '' ? 'cleared' : 'retained')
  const sending = inputState === 'sending'
  const inbox = useSession(session => session.inbox)

  useLayoutEffect(() => () => {
    capture.current?.flight.cancel()
    capture.current = undefined
  }, [sessionId])

  useLayoutEffect(() => {
    if (!sending) return
    const card = anchor.current?.closest<HTMLElement>(CARD)
    const flight = card?.closest(MAIN) ? deck.begin(card) : undefined
    // An older echo can become latest again when a steering row retires.
    capture.current = flight && {
      flight,
      before: new Set([...inbox.admitting, ...inbox.steering, ...inbox.queue]
        .flatMap(item => 'requestId' in item ? [item.requestId] : [])),
    }
    // The shell can dock the still-populated editor before the local echo arrives.
    const home = card?.closest(`${MAIN}[data-content-phase="hero"]`)
    if (!flight || !home) return
    const observer = new window.MutationObserver(() => {
      if (home.getAttribute('data-content-phase') === 'active') flight.hold(sessionId)
    })
    observer.observe(home, { attributes: true, attributeFilter: ['data-content-phase'] })
    return () => observer.disconnect()
  }, [deck, sending, sessionId])

  useLayoutEffect(() => {
    if (!capture.current) return
    const { flight, before } = capture.current
    // The Host can admit a queue-mode send directly into Chat.
    const sent = inbox.latestLocalChat
    if (sent && !before.has(sent.requestId)) flight.land(sessionId)
    else if (inputState === 'retained' || inbox.queue.some(item => 'requestId' in item && !before.has(item.requestId))) flight.cancel()
    else return
    capture.current = undefined
  }, [inbox, inputState, sessionId])

  return <span ref={anchor} hidden />
}

export function apply(ctx: PluginContext): void {
  const deck = createFlightDeck(() => ctx.get('mobileComposerCollapse')?.version === 1)
  ctx.effect(() => () => { deck.dispose() }, `${ID}: flight`)
  ctx.effect(() => ctx.provide(SERVICE, createService(deck)), `${ID}: service`)
  ctx.effect(() => ctx.slots.inject(LAYER_SLOT, () => ctx.slots.register({
    name: LAYER_SLOT, id: ID,
  }, () => <FlightLayer deck={deck} />)), `${ID}: layer`)
  ctx.effect(() => ctx.slots.inject(PROBE_SLOT, () => ctx.slots.register({
    name: PROBE_SLOT, id: ID,
  }, props => <SendProbe {...props} deck={deck} />)), `${ID}: probe`)
}
