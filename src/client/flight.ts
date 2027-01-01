/**
 * Moves a stand-in box from the composer to the bubble of the message just sent.
 *
 * The stand-in is needed because the bubble cannot carry the motion itself: DSH first renders a local
 * submission echo, then replaces it with the stored message under another React key, which would drop
 * any animation attached to the element. The stand-in measures whichever bubble is current on every
 * frame, so the replacement and any layout shift only retarget it.
 *
 * DSH scrolls the message list in one step when a message or a reply arrives. During the flight the list is
 * drawn where it was and slides to its real place on the same clock, so the message and its history move as one.
 *
 * DSH-internal shape: the `data-*` markers in `MARK` have no declared contract. When one
 * is missing the flight does not start or ends early, and the page looks as DSH ships it.
 */
import { prefersReducedMotion } from '@miorin/dsh-client-micro-ui/media'
import {
  advance, canCatchUp, catchUp, HOLD_MS, landed, mapBox, mix, progressOf, ramp, settle, TAKEOFF, type Box, type Clock,
} from '../lib/motion.js'

const BUBBLE = '[data-message-bubble]'
const PENDING = '[data-submission-echo], [data-pending-steering]'
const SENT = `:is(${PENDING}, [data-chat-flow-kind="user"], [data-chat-flow-kind="steering"])`
const MARK = {
  editor: '[data-composer-input]',
  draft: '[data-input-scroll]',
  conversation: '[data-conversation-variant="main"]',
  docked: '[data-conversation-variant="main"][data-content-phase="active"]',
  scroller: '[data-conversation-scroll]',
  seat: '[data-composer-seat]',
  /** The one element that holds every message row; the composer seat is outside it. */
  list: '[data-chat-flow]',
  row: '[data-chat-flow-kind]',
  /** Set on the list while DSH folds, reveals, and smooth-scrolls the rows itself. */
  nativeMotion: '[data-chat-motion]',
  /** Pending chat echo or steering bubble; excludes queued rows in the composer dock. */
  echo: `:is(${PENDING}):has(${BUBBLE})`,
  /** The newest message with a text bubble: the rows are siblings. */
  message: `${SENT}:not(:has(~ ${SENT})):has(${BUBBLE})`,
  bubble: BUBBLE,
} as const

const TEXT_STYLES = [
  'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'lineHeight', 'letterSpacing', 'color',
  'whiteSpace', 'wordBreak', 'overflowWrap', 'textAlign', 'direction', 'tabSize',
] as const
/**
 * Styles a home piece can take from the page around it: inherited text styles, plus sizes and colors that a
 * theme or a scoped variable sets through an ancestor. The rest comes from the classes the clone keeps.
 * Copying every computed property (about 1000 per element) blocks the main thread just as the flight starts.
 */
const PIECE_STYLES = [...TEXT_STYLES, 'maxWidth', 'backgroundColor', 'opacity', 'fill', 'stroke'] as const
const SEAT_MS = 240
const COMPOSER_TRANSITION = '--dsh-composer-transition-properties'
/** How long a send may take to add its message. A failed send never does. */
const WATCH_MS = 5000
/** Input that moves the list under the reader's hand. */
const READER_SCROLL = ['wheel', 'touchmove'] as const

export interface Flight {
  /** Keep the captured home card in place if the shell opens before acceptance. */
  hold(sessionId: string): void
  /** The message was accepted by this Session: show the stand-in and fly to its newest bubble. */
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
   * @param card - the input card, on a home page or docked under a conversation.
   * @param field - the element inside it that holds the text; the native editor when omitted.
   * @returns the flight, or undefined when there is nothing to move or motion is reduced.
   */
  begin(card: HTMLElement, field?: HTMLElement | null): Flight | undefined
  dispose(): void
}

interface Surface {
  readonly background: string
  readonly radius: number
  readonly shadow: string
}

interface TextLayer {
  readonly node: HTMLElement
  /** Left edge and middle of the first line, relative to the box. */
  readonly left: number
  readonly middle: number
  readonly lineHeight: number
}

interface Placed {
  readonly box: Box
  readonly surface: Surface
  readonly text: TextLayer
}

interface Source extends Placed {
  /** The home card flies as a whole. Later sends only lift the draft area. */
  readonly origin: 'home' | 'docked' | 'external'
  /** Home-only pieces (headline, fish, workspace row) that fade out as the text leaves. */
  readonly chrome: readonly ChromeSnapshot[]
}

interface Target extends Placed {
  /** How far the box is still drawn from the message. */
  readonly gap: Box
}

interface ChromeSnapshot {
  readonly box: Box
  readonly node: HTMLElement
  readonly source: HTMLElement
}

/** A message row that was on screen before the send, and where it is laid out. */
interface Anchor {
  readonly row: HTMLElement
  readonly top: number
}

interface RowWatch {
  /** Stop watching. @returns the last visible row as the reader last saw it. */
  end(): Anchor | undefined
}

/** The message list while the flight moves or fades it. */
interface MessageList {
  readonly element: HTMLElement
  readonly previous: { readonly transform: string, readonly opacity: string }
}

const conversationOf = (sessionId: string): string =>
  `${MARK.conversation}[data-conversation-session="${CSS.escape(sessionId)}"]`

/** Pin the styles that the clone would lose outside the conversation. */
function copyStyles(from: Element, to: Element): void {
  const computed = getComputedStyle(from)
  const style = (to as HTMLElement | SVGElement).style as CSSStyleDeclaration | undefined
  if (style !== undefined) for (const name of PIECE_STYLES) style[name] = computed[name]
  for (const [index, child] of [...from.children].entries()) copyStyles(child, to.children[index]!)
}

function snapshot(element: HTMLElement): HTMLElement {
  const clone = element.cloneNode(true) as HTMLElement
  copyStyles(element, clone)
  // The wrapper is the captured border box: the clone fills it, whatever its own size and margins refer to.
  Object.assign(clone.style, { margin: '0', boxSizing: 'border-box', width: '100%', height: '100%' })
  return clone
}

/** Visible pieces of the home screen outside the composer card, such as the headline and workspace row. */
function captureChrome(card: HTMLElement): readonly ChromeSnapshot[] {
  const seat = card.closest(MARK.seat)
  if (seat === null) return []
  const visible = (element: Element): boolean => {
    const box = boxOf(element)
    return box.width > 0 && box.height > 0
  }
  const outside = [...seat.querySelectorAll<HTMLElement>('*')].filter(element =>
    !element.contains(card) && !card.contains(element) && visible(element))
  const tops = outside.filter(element => !outside.some(other => other !== element && other.contains(element)))
  return tops.map(element => ({ box: boxOf(element), node: snapshot(element), source: element }))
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

function isTransparentBackground(background: string): boolean {
  const normalized = background.trim().toLowerCase()
  return normalized === '' || normalized === 'transparent' || normalized === 'rgba(0, 0, 0, 0)'
}

/**
 * UserMessageBubble with `fit` moves its visual surface, padding, and horizontal
 * translation into its inner `.lines` child while keeping the outer element a
 * transparent clipping box.
 */
function bubbleSurfaceElement(bubble: HTMLElement): HTMLElement {
  const child = bubble.firstElementChild
  return child instanceof HTMLElement && isTransparentBackground(getComputedStyle(bubble).backgroundColor)
    ? child
    : bubble
}

function bubbleSurfaceOf(bubble: HTMLElement): Surface {
  const target = bubbleSurfaceElement(bubble)
  const surface = surfaceOf(target)
  if (target === bubble || surface.radius > 0) return surface
  return { ...surface, radius: parseFloat(getComputedStyle(bubble).borderTopLeftRadius) || 0 }
}

function bubbleBoxOf(bubble: HTMLElement): Box {
  const outer = boxOf(bubble)
  const target = bubbleSurfaceElement(bubble)
  if (target === bubble) return outer
  const inner = boxOf(target)
  const left = Math.max(outer.left, inner.left)
  const top = Math.max(outer.top, inner.top)
  const right = Math.min(outer.left + outer.width, inner.left + inner.width)
  const bottom = Math.min(outer.top + outer.height, inner.top + inner.height)
  return { left, top, width: Math.max(0, right - left), height: Math.max(0, bottom - top) }
}

/** A form field scrolls its own text and keeps it out of `innerText`. */
const isField = (element: HTMLElement): element is HTMLTextAreaElement => element.localName === 'textarea'
const textOf = (element: HTMLElement): string => isField(element) ? element.value : element.innerText

/** Copy the rendered text of `element`; `box` is the surface it sits in. */
function textLayer(element: HTMLElement, box: Box): TextLayer {
  const style = getComputedStyle(element)
  const outer = boxOf(element)
  const inset = (side: 'Left' | 'Right' | 'Top'): number => parseFloat(style[`padding${side}`]) || 0
  const width = isField(element) ? element.clientWidth : outer.width
  const node = document.createElement('div')
  node.className = 'dsh-fmm-text'
  for (const name of TEXT_STYLES) node.style[name] = style[name]
  // Fitted bubbles set `white-space: pre-line` around explicit `.spaces` spans;
  // flattening to `textContent` drops those spans, so preserve whitespace with `pre-wrap`.
  if (style.whiteSpace === 'pre-line') node.style.whiteSpace = 'pre-wrap'
  node.style.width = `${width - inset('Left') - inset('Right')}px`
  node.textContent = textOf(element).replace(/\n$/u, '')
  const lineHeight = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.2 || 24
  const top = outer.top + inset('Top') - box.top - (isField(element) ? element.scrollTop : 0)
  return { node, left: outer.left + inset('Left') - box.left, middle: top + lineHeight / 2, lineHeight }
}

/** The composer and the bubble use different line heights, so the copies are placed by the middle of their first line. */
function placeText({ node, lineHeight }: TextLayer, left: number, middle: number): void {
  node.style.transform = `translate(${left}px, ${middle - lineHeight / 2}px)`
}

/** Whether a mounted copy takes more than one line. */
const wraps = ({ node, lineHeight }: TextLayer): boolean => boxOf(node).height > lineHeight * 1.5

/** The last message row on screen; undefined when the reader is elsewhere in the conversation, or it is empty. */
function lastRow(conversation: Element | null): Anchor | undefined {
  const scroller = conversation?.querySelector(MARK.scroller)
  const list = conversation?.querySelector(MARK.list)
  if (!scroller || !list) return undefined
  const row = [...list.querySelectorAll<HTMLElement>(MARK.row)].reverse().find(item => boxOf(item).height > 0)
  if (row === undefined) return undefined
  const box = boxOf(row)
  const view = boxOf(scroller)
  return box.top < view.top + view.height && box.top + box.height > view.top ? { row, top: box.top } : undefined
}

/**
 * Follow where the last row is painted until the message is added. Between two frames DSH can clear a tall draft
 * and scroll before it adds the message, so a position read at that moment is one that the reader never saw.
 */
function watchLastRow(conversation: Element): RowWatch {
  let seen = lastRow(conversation)
  let started: number | undefined
  // The newest resize observer runs last in a frame, right before it is painted.
  const painted = new ResizeObserver(() => { seen = lastRow(conversation) })
  const tick = (now: number): void => {
    started ??= now
    painted.disconnect()
    if (now - started > WATCH_MS) { seen = undefined; return }
    painted.observe(conversation)
    frame = requestAnimationFrame(tick)
  }
  let frame = requestAnimationFrame(tick)
  return {
    end() {
      cancelAnimationFrame(frame)
      painted.disconnect()
      return seen
    },
  }
}

/** Docked sends only fly when the new chat echo exists and is already within the scroll area above the toolbar. */
function canLandDocked(sessionId: string, bottom: number): boolean {
  const conversation = document.querySelector(conversationOf(sessionId))
  if (conversation === null || conversation.querySelector(MARK.echo) === null) return false
  const bubble = conversation.querySelector<HTMLElement>(`${MARK.message} ${MARK.bubble}`)
  if (bubble === null) return false
  const scroller = conversation.querySelector(MARK.scroller)
  if (scroller === null) return true
  const box = bubbleBoxOf(bubble)
  const view = boxOf(scroller)
  return box.top < Math.min(view.top + view.height, bottom) && box.top + box.height > view.top
}

interface RunningFlight {
  accept(): void
  stop(): void
}

/**
 * Run one visible flight.
 * @param host - layer owned by this plugin.
 * @param card - the captured card, which can stay on screen until the conversation opens.
 * @param source - capture taken when the message was sent.
 * @param sessionId - Session whose newest bubble receives the box.
 * @param before - where the conversation stood before the message was added.
 * @param pending - the shell opened before the local request was accepted.
 * @param rise - whether a full composer enters below the home card.
 * @param ended - called once, when the stand-in is gone.
 * @returns controls for the pending or accepted flight.
 */
function launch(
  host: HTMLElement, card: HTMLElement, source: Source, sessionId: string, before: Anchor | undefined,
  pending: boolean, rise: boolean, ended: () => void,
): RunningFlight {
  const root = conversationOf(sessionId)
  // Rules rather than inline styles: they also cover the element that replaces the echo. Opacity keeps the
  // real message readable by assistive technology while the stand-in covers it.
  const hide = document.createElement('style')
  hide.textContent = `${root} ${MARK.message} ${MARK.bubble} { opacity: 0 !important; }
${root} ${MARK.message} { opacity: 0; }`
  // The sticky seat is flush with the card. Clip inside it, leaving enough room for the
  // top shadow without moving the seat or creating a hit area over the transcript.
  const dock = source.origin === 'home' ? document.createElement('style') : undefined
  const seatSelector = `${root} ${MARK.seat}`
  const input = `${seatSelector} :has(> [data-composer-card])`
  let dockStyle: CSSStyleDeclaration | undefined
  let dockClock = TAKEOFF
  const showDock = (): void => {
    if (!dock) return
    if (!rise) { dock.remove(); return }
    const stack = `${seatSelector} :has(> * [data-composer-card])`
    dock.textContent = `
      ${input} { translate: 0 100%; opacity: 0; }
      ${stack} {
        overflow: clip;
        padding-top: 32px;
        margin-top: -32px;
        pointer-events: none;
      }
      :where(${stack} > *) { pointer-events: auto; }`
    dockStyle = (dock.sheet?.cssRules[0] as CSSStyleRule | undefined)?.style
  }
  if (dock) {
    host.append(dock)
    if (pending) {
      const hidden = rise ? `${input}, ${root} [data-composer-card]` : `${root} [data-composer-card]`
      dock.textContent = `${hidden} { visibility: hidden !important; }`
    } else showDock()
  }
  const ghost = document.createElement('div')
  ghost.className = 'dsh-fmm-box'
  const surface = document.createElement('div')
  surface.className = 'dsh-fmm-surface'
  const words = document.createElement('div')
  words.className = 'dsh-fmm-words'
  words.append(source.text.node)
  ghost.append(surface, words)
  host.append(hide, ghost)
  const messageRule = hide.sheet?.cssRules[1] as CSSStyleRule | undefined

  const origin = boxOf(host)
  // The phone seat keeps its status strip. Fade only pieces removed with the home.
  const chromeRuns = source.chrome.filter(item => !item.source.isConnected).map(item => {
    const wrapper = document.createElement('div')
    wrapper.className = 'dsh-fmm-chrome'
    wrapper.style.left = `${item.box.left - origin.left}px`
    wrapper.style.top = `${item.box.top - origin.top}px`
    wrapper.style.width = `${item.box.width}px`
    wrapper.style.height = `${item.box.height}px`
    wrapper.append(item.node)
    host.insertBefore(wrapper, ghost)
    return wrapper
  })

  let frame = 0
  let last: number | undefined
  let held = 0
  let clock: Clock = TAKEOFF
  // Fades follow the furthest progress so far, because a late jump winds the clock back.
  let shown = 0
  // The gap between box and message, and the lag of the list behind its place, shrink with `rest`, the part of the
  // curve still ahead. They take up every jump of the message or the list, so nothing on screen jumps with it.
  let rest = 1
  let target: Target | undefined
  let lag = 0
  let anchor = before
  let list: MessageList | undefined
  /** The part of `lag` that the list carries now, in whole device pixels to keep its text sharp. */
  let shift = 0
  let readerScrolls = false
  let crossFade = false
  let opened = false
  let seatShown = source.origin !== 'external'
  let done = false

  const restoreList = (): void => {
    if (list === undefined) return
    list.element.style.transform = list.previous.transform
    list.element.style.opacity = list.previous.opacity
    list = undefined
    shift = 0
  }

  const onReaderScroll = (): void => { readerScrolls = true }

  const stop = (): void => {
    if (done) return
    done = true
    cancelAnimationFrame(frame)
    resized.disconnect()
    document.removeEventListener('visibilitychange', stop)
    for (const type of READER_SCROLL) document.removeEventListener(type, onReaderScroll, true)
    hide.remove()
    dock?.remove()
    ghost.remove()
    for (const wrapper of chromeRuns) wrapper.remove()
    restoreList()
    host.style.clipPath = ''
    ended()
  }

  const holdList = (conversation: Element | null): void => {
    const element = conversation?.querySelector<HTMLElement>(MARK.list) ?? undefined
    if (element === list?.element) return
    restoreList()
    if (element === undefined) return
    list = { element, previous: { transform: element.style.transform, opacity: element.style.opacity } }
    resized.observe(element)
  }

  /** Where an element of the list is laid out, without the shift that the flight itself puts on the list. */
  const layoutOf = (element: Element): Box => {
    const box = boxOf(element)
    return { ...box, top: box.top - shift }
  }

  /** Draw the box and the list where this frame shows them, wherever DSH has just put the message. */
  const place = (conversation: Element | null): void => {
    holdList(conversation)
    const bubble = conversation?.querySelector<HTMLElement>(`${MARK.message} ${MARK.bubble}`) ?? null
    const origin = boxOf(host)
    // A list that DSH or the reader moves step by step needs no smoothing; the box still leaves from its source.
    const absorbs = canCatchUp(clock) && !readerScrolls && list?.element.matches(MARK.nativeMotion) !== true
    let jump = 0
    if (anchor !== undefined) {
      const { top, height } = layoutOf(anchor.row)
      // A row that was removed or folded away no longer tells where the list is.
      if (height > 0) {
        const moved = top - anchor.top
        anchor = { ...anchor, top }
        if (absorbs) lag -= moved
        jump = Math.abs(moved)
      }
    }
    if (target !== undefined && bubble !== null) {
      // Between the echo and the stored message there may be no bubble; keep the last target.
      const rawBox = bubbleBoxOf(bubble)
      const box = { ...rawBox, top: rawBox.top - shift }
      const moved = mapBox(box, target.box, (to, from) => to - from)
      const gap = mapBox(target.gap, moved, (from, by) => from - by * (absorbs ? 1 : rest))
      jump = Math.max(jump, Math.abs(moved.top))
      target = { ...target, box, gap }
    }
    if (absorbs && jump > 1) {
      clock = catchUp(clock)
      rest = 1 - progressOf(clock)
    }

    shift = Math.round(lag * devicePixelRatio) / devicePixelRatio
    if (list !== undefined) {
      list.element.style.transform = shift === 0 ? list.previous.transform : `translateY(${shift}px)`
    }
    const box = target === undefined ? source.box : mapBox(target.box, target.gap, (to, by) => to + by)
    ghost.style.transform = `translate(${box.left - origin.left}px, ${box.top - origin.top}px)`
    ghost.style.width = `${box.width}px`
    ghost.style.height = `${box.height}px`
  }
  // DSH also scrolls the list from a resize observer, after the frame's own callbacks. This observer is newer, so
  // it runs after that one and corrects the same frame before it is painted.
  const resized = new ResizeObserver(() => { if (!done) place(document.querySelector(root)) })

  const dress = (progress: number, scroller: Element | null, seat: Element | null): void => {
    const to = target ?? source
    ghost.style.borderRadius = `${mix(source.surface.radius, to.surface.radius, progress)}px`
    surface.style.backgroundColor = progress === 0 ? source.surface.background
      : progress === 1 ? to.surface.background
      : `color-mix(in srgb, ${to.surface.background} ${progress * 100}%, ${source.surface.background})`
    surface.style.opacity = '1'
    ghost.style.setProperty('--dsh-fmm-shadow', source.surface.shadow)
    // An external home may still paint its own shadow while the conversation opens.
    const covered = source.origin === 'external' && target === undefined && card.isConnected
    ghost.style.setProperty('--dsh-fmm-shadow-opacity', covered ? '0' : String(1 - progress))
    for (const wrapper of chromeRuns) wrapper.style.opacity = String(1 - ramp(0, 0.35, progress))
    // The chat opens where the home was, so its rows come in as the home pieces go out.
    if (list !== undefined && (source.origin === 'home' || (source.origin === 'external' && target !== undefined))) {
      list.element.style.opacity = String(ramp(0.3, 0.75, progress))
    }
    const left = mix(source.text.left, to.text.left, progress)
    const middle = mix(source.text.middle, to.text.middle, progress)
    placeText(source.text, left, middle)
    if (target !== undefined) {
      placeText(target.text, left, middle)
      source.text.node.style.opacity = String(crossFade ? 1 - ramp(0.1, 0.6, progress) : 0)
      target.text.node.style.opacity = String(crossFade ? ramp(0.2, 0.7, progress) : 1)
    }
    // Attachments, time, and actions belong to the message; they arrive with it.
    messageRule?.style.setProperty('opacity', String(ramp(0.8, 1, progress)))
    if (scroller === null) return
    // A long message ends under the header and the docked composer, as the real bubble does.
    const origin = boxOf(host)
    const view = boxOf(scroller)
    const viewEnd = view.top + view.height
    // On the docked card the toolbar stays below the text area, so keep the bottom clip above it.
    const end0 = source.origin === 'docked'
      ? source.box.top + source.box.height
      : Math.max(viewEnd, source.box.top + source.box.height)
    const clipTop = mix(Math.min(view.top, source.box.top), view.top, progress)
    const clipEnd = mix(end0, seat === null ? viewEnd : Math.min(viewEnd, boxOf(seat).top), progress)
    host.style.clipPath = `inset(${clipTop - origin.top}px 0 ${origin.top + origin.height - clipEnd}px 0)`
  }

  // The first animation frame only sets the clock, so the first painted frame shows the box at its source.
  const tick = (now?: number): void => {
    // The previous frame showed the box exactly on the message.
    if (landed(clock)) { stop(); return }
    const step = now === undefined || last === undefined ? 0 : now - last
    last = now
    const conversation = document.querySelector<HTMLElement>(root)
    const scroller = conversation?.querySelector(MARK.scroller) ?? null
    const seat = conversation?.querySelector(MARK.seat) ?? null
    const bubble = conversation?.querySelector<HTMLElement>(`${MARK.message} ${MARK.bubble}`) ?? null
    // The reader left this conversation while the message was on its way.
    if (opened && conversation === null) { stop(); return }
    opened = conversation !== null
    if (!seatShown && seat !== null) {
      seatShown = true
      seat.animate([{ opacity: 0 }, { opacity: 1 }], {
        duration: SEAT_MS, delay: 60, easing: 'cubic-bezier(0.2, 0, 0, 1)', fill: 'backwards',
      })
    }
    if (target !== undefined) {
      clock = advance(clock, step)
      const left = 1 - progressOf(clock)
      target = { ...target, gap: mapBox(target.gap, target.gap, value => value * left / rest) }
      lag *= left / rest
      rest = left
    } else if (!pending && bubble !== null) {
      const box = bubbleBoxOf(bubble)
      const gap = mapBox(source.box, box, (from, to) => from - to)
      target = { box, gap, surface: bubbleSurfaceOf(bubble), text: textLayer(bubbleSurfaceElement(bubble), box) }
      words.append(target.text.node)
      // One line reads the same at both ends; wrapped text breaks differently, so it cross-fades.
      crossFade = wraps(source.text) || wraps(target.text)
    } else {
      held += step
      if (held > HOLD_MS) { stop(); return }
    }
    place(conversation)
    shown = Math.max(shown, progressOf(clock))
    dress(shown, scroller, seat)
    // Start on acceptance even if the bubble mounts late. Use the same capped frame steps
    // as the flight so cleanup never cuts off the entrance or rewinds it on a retarget.
    if (dockStyle) {
      dockClock = advance(dockClock, step)
      const amount = settle((dockClock.total - 36) / 350)
      if (amount === 1) {
        dock?.remove()
        dockStyle = undefined
      } else {
        dockStyle.translate = `0 ${(1 - amount) * 100}%`
        dockStyle.opacity = String(amount)
      }
    }
    frame = requestAnimationFrame(tick)
  }

  document.addEventListener('visibilitychange', stop)
  for (const type of READER_SCROLL) document.addEventListener(type, onReaderScroll, { capture: true, passive: true })
  // Run synchronously before the first paint of the chat layout.
  tick()
  return {
    accept() {
      if (done) return
      pending = false
      showDock()
    },
    stop,
  }
}

export function createFlightDeck(hasCollapsedComposer: () => boolean): FlightDeck {
  let layer: HTMLElement | undefined
  let stopCurrent: (() => void) | undefined
  let watch: RowWatch | undefined
  const transitionHolds = new Map<HTMLElement, number>()
  const activeReleases = new Set<() => void>()

  const holdComposerTransition = (target: HTMLElement): (() => void) => {
    const count = transitionHolds.get(target) ?? 0
    transitionHolds.set(target, count + 1)
    if (count === 0) target.style.setProperty(COMPOSER_TRANSITION, 'none')
    let released = false
    const release = (): void => {
      if (released) return
      released = true
      activeReleases.delete(release)
      const remaining = (transitionHolds.get(target) ?? 1) - 1
      if (remaining <= 0) {
        transitionHolds.delete(target)
        void target.offsetHeight
        target.style.removeProperty(COMPOSER_TRANSITION)
      } else {
        transitionHolds.set(target, remaining)
      }
    }
    activeReleases.add(release)
    return release
  }

  const releaseAllTransitions = (): void => {
    for (const release of [...activeReleases]) release()
  }

  return {
    attach(next) {
      layer = next
      return () => {
        if (layer !== next) return
        stopCurrent?.()
        releaseAllTransitions()
        layer = undefined
      }
    },
    begin(card, field = card.querySelector<HTMLElement>(MARK.editor)) {
      if (layer === undefined || field === null || textOf(field).trim() === '' || prefersReducedMotion()) return undefined
      const releaseTransition = holdComposerTransition(card)
      const chat = card.closest(MARK.docked)
      const origin = chat !== null ? 'docked' : card.closest(MARK.conversation) ? 'home' : 'external'
      // The docked card keeps its controls and shadow, so only its text area lifts off.
      const box = boxOf(origin === 'docked' ? field.closest(MARK.draft) ?? card : card)
      if (box.width === 0) {
        releaseTransition()
        return undefined
      }
      const surface = surfaceOf(card)
      const source: Source = {
        origin,
        box,
        surface: origin === 'docked' ? { ...surface, shadow: 'none' } : surface,
        text: textLayer(field, box),
        chrome: origin === 'home' ? captureChrome(card) : [],
      }
      watch?.end()
      const ownWatch = watch = chat === null ? undefined : watchLastRow(chat)
      let running: RunningFlight | undefined
      const start = (sessionId: string, pending: boolean): void => {
        const before = ownWatch?.end()
        if (layer === undefined || document.hidden) {
          releaseTransition()
          return
        }
        stopCurrent?.()
        if (source.origin === 'docked' && !canLandDocked(sessionId, source.box.top + source.box.height)) {
          releaseTransition()
          return
        }
        const rise = source.origin === 'home' && !hasCollapsedComposer()
        const own = launch(layer, card, source, sessionId, before, pending, rise, () => {
          if (stopCurrent === own.stop) stopCurrent = undefined
          releaseTransition()
        })
        running = own
        stopCurrent = own.stop
      }
      let closed = false
      return {
        hold(sessionId) {
          if (!closed && !running && source.origin === 'home') start(sessionId, true)
        },
        land(sessionId) {
          if (closed) return
          closed = true
          if (running) running.accept()
          else start(sessionId, false)
        },
        cancel() {
          closed = true
          ownWatch?.end()
          if (running) running.stop()
          else releaseTransition()
        },
      }
    },
    dispose() {
      watch?.end()
      stopCurrent?.()
      releaseAllTransitions()
    },
  }
}
