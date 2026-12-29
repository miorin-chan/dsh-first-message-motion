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
 * DSH-internal shape (0.4.0-rc.1): the `data-*` markers in `MARK` have no declared contract. When one
 * is missing the flight does not start or ends early, and the page looks as DSH ships it.
 */
import { prefersReducedMotion } from '@miorin/dsh-client-micro-ui/media'
import {
  advance, canCatchUp, catchUp, HOLD_MS, landed, mapBox, mix, progressOf, ramp, TAKEOFF, type Box, type Clock,
} from '../lib/motion.js'

const BUBBLE = '[data-message-bubble]'
const PENDING = '[data-submission-echo], [data-pending-steering]'
const SENT = `:is(${PENDING}, [data-chat-flow-kind="user"], [data-chat-flow-kind="steering"])`
const MARK = {
  editor: '[data-composer-input]',
  draft: '[data-input-scroll]',
  card: '[data-composer-card]',
  placeholder: '[data-composer-placeholder]',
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
/** How long a send may take to add its message. A failed send never does. */
const WATCH_MS = 5000
/** Input that moves the list under the reader's hand. */
const READER_SCROLL = ['wheel', 'touchmove'] as const

export interface Flight {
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
  /** Sent from the composer under a conversation, which stays in place. */
  readonly docked: boolean
  /**
   * Sent from the DSH home screen: only the text rises to the message.
   * Other home pages keep carrying their whole card.
   */
  readonly split: boolean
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

interface ChromeRun {
  readonly wrapper: HTMLElement
  readonly original: HTMLElement
  readonly previous: string
  readonly hidden: boolean
}

interface Down {
  readonly card: HTMLElement
  readonly scroll: HTMLElement | null
  readonly placeholder: HTMLElement | null
  readonly to: Box
  readonly scrollFrom: number
  readonly scrollTo: number
  readonly widthChanges: boolean
  readonly previous: {
    readonly transform: string
    readonly width: string
    readonly scrollHeight: string
    readonly placeholderOpacity: string
  }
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
  const bubble = conversation.querySelector(`${MARK.message} ${MARK.bubble}`)
  if (bubble === null) return false
  const scroller = conversation.querySelector(MARK.scroller)
  if (scroller === null) return true
  const box = boxOf(bubble)
  const view = boxOf(scroller)
  return box.top < Math.min(view.top + view.height, bottom) && box.top + box.height > view.top
}

/**
 * Run one visible flight.
 * @param host - layer owned by this plugin.
 * @param card - the captured card, which can stay on screen until the conversation opens.
 * @param source - capture taken when the message was sent.
 * @param sessionId - Session whose newest bubble receives the box.
 * @param before - where the conversation stood before the message was added.
 * @param slideFrame - move the real home card down when the destination is a full composer.
 * @param ended - called once, when the stand-in is gone.
 * @returns ends the flight at once.
 */
function launch(
  host: HTMLElement, card: HTMLElement, source: Source, sessionId: string, before: Anchor | undefined,
  slideFrame: boolean, ended: () => void,
): () => void {
  const root = conversationOf(sessionId)
  // Rules rather than inline styles: they also cover the element that replaces the echo. Opacity keeps the
  // real message readable by assistive technology while the stand-in covers it.
  const hide = document.createElement('style')
  hide.textContent = `${root} ${MARK.message} ${MARK.bubble} { opacity: 0 !important; }
${root} ${MARK.message} { opacity: 0; }`
  // The flight draws the docked frame itself until the downward move starts.
  let seatHide: HTMLStyleElement | undefined
  if (slideFrame) {
    seatHide = document.createElement('style')
    seatHide.className = 'dsh-fmm-seat-hide'
    seatHide.textContent = `${root} ${MARK.seat}:has(${MARK.card}) { visibility: hidden !important; }`
  }
  const ghost = document.createElement('div')
  ghost.className = 'dsh-fmm-box'
  const surface = document.createElement('div')
  surface.className = 'dsh-fmm-surface'
  const words = document.createElement('div')
  words.className = 'dsh-fmm-words'
  words.append(source.text.node)
  ghost.append(surface, words)
  host.append(hide, ...(seatHide === undefined ? [] : [seatHide]), ghost)
  const messageRule = hide.sheet?.cssRules[1] as CSSStyleRule | undefined

  const origin = boxOf(host)
  // The phone seat keeps its status strip. Fade only pieces removed with the home.
  const chrome = slideFrame ? source.chrome : source.chrome.filter(item => !item.source.isConnected)
  const chromeRuns: ChromeRun[] = chrome.map(item => {
    const wrapper = document.createElement('div')
    wrapper.className = 'dsh-fmm-chrome'
    wrapper.style.left = `${item.box.left - origin.left}px`
    wrapper.style.top = `${item.box.top - origin.top}px`
    wrapper.style.width = `${item.box.width}px`
    wrapper.style.height = `${item.box.height}px`
    wrapper.append(item.node)
    host.insertBefore(wrapper, ghost)
    const hidden = item.source.isConnected
    const previous = item.source.style.visibility
    if (hidden) item.source.style.visibility = 'hidden'
    return { wrapper, original: item.source, previous, hidden }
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
  let seatShown = source.docked || source.split
  let down: Down | undefined
  let done = false

  const restoreDown = (): void => {
    if (down === undefined) return
    const { card: composer, scroll, placeholder, previous } = down
    composer.style.transform = previous.transform
    composer.style.width = previous.width
    if (scroll !== null) scroll.style.height = previous.scrollHeight
    if (placeholder !== null) placeholder.style.opacity = previous.placeholderOpacity
    down = undefined
  }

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
    seatHide?.remove()
    seatHide = undefined
    ghost.remove()
    for (const run of chromeRuns) {
      run.wrapper.remove()
      if (run.hidden && run.original.isConnected) run.original.style.visibility = run.previous
    }
    restoreDown()
    restoreList()
    host.style.clipPath = ''
    ended()
  }

  const paintDown = (progress: number): void => {
    if (down === undefined) return
    const { card: composer, scroll, placeholder, to, scrollFrom, scrollTo, widthChanges } = down
    if (widthChanges) composer.style.width = `${mix(source.box.width, to.width, progress)}px`
    if (scroll !== null) scroll.style.height = `${mix(scrollFrom, scrollTo, progress)}px`
    if (placeholder !== null) placeholder.style.opacity = String(ramp(0.25, 0.7, progress))
    // The docked card grows upward from its sticky bottom edge as its text area changes height,
    // so measure the layout box without our offset before choosing the frame's position.
    composer.style.transform = 'none'
    const layout = boxOf(composer)
    const left = mix(source.box.left, to.left, progress)
    const top = mix(source.box.top, to.top, progress)
    composer.style.transform = `translate(${left - layout.left}px, ${top - layout.top}px)`
  }

  const startDown = (conversation: Element): void => {
    if (!slideFrame || down !== undefined) return
    const seat = conversation.querySelector(MARK.seat)
    const composer = seat?.querySelector<HTMLElement>(MARK.card) ?? null
    if (composer === null) return
    const to = boxOf(composer)
    if (to.width === 0 || to.height === 0) return
    const scroll = composer.querySelector<HTMLElement>(MARK.draft)
    const placeholder = composer.querySelector<HTMLElement>(MARK.placeholder)
    const scrollTo = scroll === null ? 0 : boxOf(scroll).height
    // The non-scroll parts of the card keep their height between the home and docked layouts, so the
    // captured card box determines how tall the input area starts before it settles.
    const scrollFrom = scroll === null ? 0 : Math.max(scrollTo, source.box.height - (to.height - scrollTo))
    down = {
      card: composer,
      scroll,
      placeholder,
      to,
      scrollFrom,
      scrollTo,
      widthChanges: Math.abs(source.box.width - to.width) > 0.5,
      previous: {
        transform: composer.style.transform,
        width: composer.style.width,
        scrollHeight: scroll?.style.height ?? '',
        placeholderOpacity: placeholder?.style.opacity ?? '',
      },
    }
    seatHide?.remove()
    seatHide = undefined
    paintDown(0)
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
    const bubble = conversation?.querySelector(`${MARK.message} ${MARK.bubble}`) ?? null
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
      const box = layoutOf(bubble)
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
    if (source.split) {
      if (target !== undefined || !slideFrame) {
        // Only the text travels to the message; the bubble surface appears as it arrives.
        surface.style.backgroundColor = to.surface.background
        surface.style.opacity = String(ramp(0.45, 0.95, progress))
        ghost.style.setProperty('--dsh-fmm-shadow', to.surface.shadow)
        ghost.style.setProperty('--dsh-fmm-shadow-opacity', String(ramp(0.45, 0.95, progress)))
      } else {
        surface.style.backgroundColor = source.surface.background
        surface.style.opacity = '1'
        ghost.style.setProperty('--dsh-fmm-shadow', source.surface.shadow)
        ghost.style.setProperty('--dsh-fmm-shadow-opacity', '1')
      }
    } else {
      surface.style.backgroundColor =
        `color-mix(in srgb, ${to.surface.background} ${progress * 100}%, ${source.surface.background})`
      surface.style.opacity = '1'
      ghost.style.setProperty('--dsh-fmm-shadow', source.surface.shadow)
      // While it waits above the card itself, the card already casts the shadow.
      ghost.style.setProperty('--dsh-fmm-shadow-opacity', target === undefined && card.isConnected ? '0' : String(1 - progress))
    }
    for (const run of chromeRuns) run.wrapper.style.opacity = String(1 - ramp(0, 0.35, progress))
    // The chat opens where the home was, so its rows come in as the home pieces go out.
    if (!source.docked && list !== undefined && target !== undefined) {
      list.element.style.opacity = String(ramp(0.3, 0.75, progress))
    }
    paintDown(progress)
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
    const end0 = source.docked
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
      seat.animate([{ opacity: 0, transform: 'translateY(12px)' }, { opacity: 1, transform: 'none' }], {
        duration: SEAT_MS, delay: 60, easing: 'cubic-bezier(0.2, 0, 0, 1)', fill: 'backwards',
      })
    }
    if (target !== undefined) {
      clock = advance(clock, step)
      const left = 1 - progressOf(clock)
      target = { ...target, gap: mapBox(target.gap, target.gap, value => value * left / rest) }
      lag *= left / rest
      rest = left
    } else if (bubble !== null) {
      const box = boxOf(bubble)
      const gap = mapBox(source.box, box, (from, to) => from - to)
      target = { box, gap, surface: surfaceOf(bubble), text: textLayer(bubble, box) }
      words.append(target.text.node)
      // One line reads the same at both ends; wrapped text breaks differently, so it cross-fades.
      crossFade = wraps(source.text) || wraps(target.text)
    } else {
      held += step
      if (held > HOLD_MS) { stop(); return }
    }
    if (target !== undefined && conversation !== null) startDown(conversation)
    place(conversation)
    shown = Math.max(shown, progressOf(clock))
    dress(shown, scroller, seat)
    frame = requestAnimationFrame(tick)
  }

  document.addEventListener('visibilitychange', stop)
  for (const type of READER_SCROLL) document.addEventListener(type, onReaderScroll, { capture: true, passive: true })
  // Runs inside the commit that swaps the home for the chat, so no frame shows the bubble first.
  tick()
  return stop
}

export function createFlightDeck(hasCollapsedComposer: () => boolean): FlightDeck {
  let layer: HTMLElement | undefined
  let stopCurrent: (() => void) | undefined
  let watch: RowWatch | undefined

  return {
    attach(next) {
      layer = next
      return () => {
        if (layer !== next) return
        stopCurrent?.()
        layer = undefined
      }
    },
    begin(card, field = card.querySelector<HTMLElement>(MARK.editor)) {
      if (layer === undefined || field === null || textOf(field).trim() === '' || prefersReducedMotion()) return undefined
      const chat = card.closest(MARK.docked)
      const docked = chat !== null
      const split = !docked && card.closest(MARK.conversation) !== null
      // The docked card keeps its controls and shadow, so only its text area lifts off.
      const box = boxOf(docked ? field.closest(MARK.draft) ?? card : card)
      if (box.width === 0) return undefined
      const surface = surfaceOf(card)
      const source: Source = {
        docked,
        box,
        surface: docked ? { ...surface, shadow: 'none' } : surface,
        text: textLayer(field, box),
        split,
        chrome: split ? captureChrome(card) : [],
      }
      watch?.end()
      const ownWatch = watch = chat === null ? undefined : watchLastRow(chat)
      let used = false
      let stop: (() => void) | undefined
      return {
        land(sessionId) {
          const before = ownWatch?.end()
          if (used || layer === undefined || document.hidden) return
          used = true
          stopCurrent?.()
          if (source.docked && !canLandDocked(sessionId, source.box.top + source.box.height)) return
          // The phone preview owns the frame from acceptance, even before its dock slot mounts.
          const slideFrame = source.split && !hasCollapsedComposer()
          const own = launch(layer, card, source, sessionId, before, slideFrame, () => {
            if (stopCurrent === own) stopCurrent = undefined
          })
          stop = own
          stopCurrent = own
        },
        cancel() {
          used = true
          ownWatch?.end()
          stop?.()
        },
      }
    },
    dispose() {
      watch?.end()
      stopCurrent?.()
    },
  }
}
