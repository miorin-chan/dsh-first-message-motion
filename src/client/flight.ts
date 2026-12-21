/**
 * Moves a stand-in box from the home input card to the first message bubble.
 *
 * The stand-in is needed because the bubble cannot carry the motion itself: DSH first renders a local
 * submission echo, then replaces it with the stored message under another React key, which would drop
 * any animation attached to the element. The stand-in measures whichever bubble is current on every
 * frame, so the replacement and any layout shift only retarget it.
 *
 * DSH-internal shape (0.3.0-rc.4): the `data-*` markers in `MARK` have no declared contract. When one
 * is missing the flight does not start or ends early, and the page looks as DSH ships it.
 */
import { advance, FLIGHT_MS, HOLD_MS, mix, mixBox, ramp, settle, type Box } from '../lib/motion.js'

const MARK = {
  editor: '[data-composer-input]',
  conversation: '[data-conversation-variant="main"]',
  scroller: '[data-conversation-scroll]',
  seat: '[data-composer-seat]',
  message: ':is([data-submission-echo], [data-chat-flow-kind="user"])',
  bubble: '[data-message-bubble]',
} as const

const TEXT_STYLES = [
  'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'lineHeight', 'letterSpacing', 'color',
  'whiteSpace', 'wordBreak', 'overflowWrap', 'textAlign', 'direction', 'tabSize',
] as const
const SEAT_MS = 240

export interface Flight {
  /** The message was accepted by this Session: show the stand-in and fly to its first bubble. */
  land(sessionId: string): void
  /** Drop the flight; a visible stand-in disappears at once. */
  cancel(): void
}

export interface FlightDeck {
  /**
   * Host the stand-in.
   * @param layer - element owned by this plugin.
   * @returns detaches the layer and ends its flight.
   */
  attach(layer: HTMLElement): () => void
  /**
   * Capture the card and its text while both are still on screen.
   * @param source - the home input card.
   * @returns the flight, or undefined when there is nothing to move or motion is reduced.
   */
  begin(source: HTMLElement): Flight | undefined
  dispose(): void
}

interface Surface {
  readonly background: string
  readonly radius: number
  readonly shadow: string
}

interface TextLayer {
  readonly node: HTMLElement
  /** Text origin relative to its box. */
  readonly left: number
  readonly top: number
  readonly lines: number
}

interface Source {
  readonly box: Box
  readonly surface: Surface
  readonly text: TextLayer
}

function boxOf(element: Element): Box {
  const { left, top, width, height } = element.getBoundingClientRect()
  return { left, top, width, height }
}

function surfaceOf(element: Element): Surface {
  const style = getComputedStyle(element)
  return {
    background: style.backgroundColor,
    radius: parseFloat(style.borderTopLeftRadius) || 0,
    shadow: style.boxShadow,
  }
}

/** Copy the rendered text of `element`; `box` is the surface it sits in. */
function textLayer(element: HTMLElement, box: Box): TextLayer {
  const style = getComputedStyle(element)
  const outer = boxOf(element)
  const inset = (side: 'Left' | 'Right' | 'Top'): number => parseFloat(style[`padding${side}`]) || 0
  const range = document.createRange()
  range.selectNodeContents(element)
  const node = document.createElement('div')
  node.className = 'dsh-fmm-text'
  for (const name of TEXT_STYLES) node.style[name] = style[name]
  node.style.width = `${outer.width - inset('Left') - inset('Right')}px`
  node.textContent = element.innerText.replace(/\n$/u, '')
  return {
    node,
    left: outer.left + inset('Left') - box.left,
    top: outer.top + inset('Top') - box.top,
    lines: Math.max(1, Math.round(range.getBoundingClientRect().height / (parseFloat(style.lineHeight) || 24))),
  }
}

const reducedMotion = (): boolean => matchMedia('(prefers-reduced-motion: reduce)').matches

/**
 * Run one visible flight.
 * @param host - layer owned by this plugin.
 * @param source - capture taken when the message was sent.
 * @param sessionId - Session whose first bubble receives the box.
 * @param ended - called once, when the stand-in is gone.
 * @returns ends the flight at once.
 */
function launch(host: HTMLElement, source: Source, sessionId: string, ended: () => void): () => void {
  const root = `${MARK.conversation}[data-conversation-session="${CSS.escape(sessionId)}"]`
  // Rules rather than inline styles: they also cover the element that replaces the echo. Opacity keeps the
  // real message readable by assistive technology while the stand-in covers it.
  const hide = document.createElement('style')
  hide.textContent = `${root} ${MARK.message} ${MARK.bubble} { opacity: 0 !important; }
${root} ${MARK.message} { opacity: 0; }`
  const ghost = document.createElement('div')
  ghost.className = 'dsh-fmm-box'
  const words = document.createElement('div')
  words.className = 'dsh-fmm-words'
  words.append(source.text.node)
  ghost.append(words)
  host.append(hide, ghost)
  const messageRule = hide.sheet?.cssRules[1] as CSSStyleRule | undefined

  let frame = 0
  let last: number | undefined
  let held = 0
  let elapsed = 0
  let target: Source | undefined
  let seatShown = false
  let done = false

  const stop = (): void => {
    if (done) return
    done = true
    cancelAnimationFrame(frame)
    document.removeEventListener('visibilitychange', stop)
    hide.remove()
    ghost.remove()
    host.style.clipPath = ''
    ended()
  }

  const paint = (progress: number, scroller: Element | null, seat: Element | null): void => {
    const origin = boxOf(host)
    const to = target ?? source
    const box = mixBox(source.box, to.box, progress)
    ghost.style.transform = `translate(${box.left - origin.left}px, ${box.top - origin.top}px)`
    ghost.style.width = `${box.width}px`
    ghost.style.height = `${box.height}px`
    ghost.style.backgroundColor =
      `color-mix(in srgb, ${to.surface.background} ${progress * 100}%, ${source.surface.background})`
    ghost.style.borderRadius = `${mix(source.surface.radius, to.surface.radius, progress)}px`
    ghost.style.setProperty('--dsh-fmm-shadow', source.surface.shadow)
    ghost.style.setProperty('--dsh-fmm-shadow-opacity', String(1 - progress))
    const left = mix(source.text.left, to.text.left, progress)
    const top = mix(source.text.top, to.text.top, progress)
    source.text.node.style.transform = `translate(${left}px, ${top}px)`
    if (target !== undefined) {
      target.text.node.style.transform = `translate(${left}px, ${top}px)`
      // One line reads the same at both ends; wrapped text breaks differently, so it cross-fades.
      const wraps = source.text.lines > 1 || target.text.lines > 1
      source.text.node.style.opacity = String(wraps ? 1 - ramp(0.1, 0.6, progress) : 0)
      target.text.node.style.opacity = String(wraps ? ramp(0.2, 0.7, progress) : 1)
    }
    // Attachments, time, and actions belong to the message; they arrive with it.
    messageRule?.style.setProperty('opacity', String(ramp(0.8, 1, progress)))
    if (scroller === null) return
    // A long message ends under the header and the docked composer, as the real bubble does.
    const view = boxOf(scroller)
    const viewEnd = view.top + view.height
    const top0 = Math.min(view.top, source.box.top)
    const end0 = Math.max(viewEnd, source.box.top + source.box.height)
    const clipTop = mix(top0, view.top, progress)
    const clipEnd = mix(end0, seat === null ? viewEnd : boxOf(seat).top, progress)
    host.style.clipPath = `inset(${clipTop - origin.top}px 0 ${origin.top + origin.height - clipEnd}px 0)`
  }

  // The first animation frame only sets the clock, so the first painted frame shows the box at its source.
  const tick = (now?: number): void => {
    const step = now === undefined || last === undefined ? 0 : now - last
    last = now
    const conversation = document.querySelector<HTMLElement>(root)
    const scroller = conversation?.querySelector(MARK.scroller) ?? null
    const seat = conversation?.querySelector(MARK.seat) ?? null
    const bubble = conversation?.querySelector<HTMLElement>(`${MARK.message} ${MARK.bubble}`) ?? null
    // The reader left this conversation while the message was on its way.
    if (target !== undefined && conversation === null) { stop(); return }
    if (!seatShown && seat !== null) {
      seatShown = true
      seat.animate([{ opacity: 0, transform: 'translateY(12px)' }, { opacity: 1, transform: 'none' }], {
        duration: SEAT_MS, delay: 60, easing: 'cubic-bezier(0.2, 0, 0, 1)', fill: 'backwards',
      })
    }
    if (target === undefined) {
      if (bubble === null) {
        held += step
        if (held > HOLD_MS) { stop(); return }
      } else {
        const box = boxOf(bubble)
        target = { box, surface: surfaceOf(bubble), text: textLayer(bubble, box) }
        words.append(target.text.node)
      }
    } else {
      elapsed = advance(elapsed, step)
      // Between the echo and the stored message there may be no bubble; keep the last target.
      if (bubble !== null) target = { ...target, box: boxOf(bubble) }
      if (elapsed >= FLIGHT_MS) { stop(); return }
    }
    paint(settle(elapsed / FLIGHT_MS), scroller, seat)
    frame = requestAnimationFrame(tick)
  }

  document.addEventListener('visibilitychange', stop)
  // Runs inside the commit that swaps the home for the chat, so no frame shows the bubble first.
  tick()
  return stop
}

export function createFlightDeck(): FlightDeck {
  let layer: HTMLElement | undefined
  let stopCurrent: (() => void) | undefined

  return {
    attach(next) {
      layer = next
      return () => {
        if (layer !== next) return
        stopCurrent?.()
        layer = undefined
      }
    },
    begin(card) {
      const editor = card.querySelector<HTMLElement>(MARK.editor)
      if (layer === undefined || editor === null || editor.innerText.trim() === '' || reducedMotion()) return undefined
      const box = boxOf(card)
      const source: Source = { box, surface: surfaceOf(card), text: textLayer(editor, box) }
      let used = false
      let stop: (() => void) | undefined
      return {
        land(sessionId) {
          if (used || layer === undefined || document.hidden) return
          used = true
          stopCurrent?.()
          const own = launch(layer, source, sessionId, () => {
            if (stopCurrent === own) stopCurrent = undefined
          })
          stop = own
          stopCurrent = own
        },
        cancel() {
          used = true
          stop?.()
        },
      }
    },
    dispose() { stopCurrent?.() },
  }
}
