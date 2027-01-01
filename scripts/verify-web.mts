// Optional integration test in default-workspace. Uses a temporary DSH profile and a loopback model.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { appendFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import {
  clickControl, composer, fixtureText, openPackage, packageDetail, q, sendMessage, typeMessage,
} from '../../../packages/dsh-plugin-shots/dist/index.js'
import { runDisposableWebProfile, type DisposableWebProfileOptions } from '../../../tools/dsh-web-drive/lib/harness.mts'
import { byLabel, dismissWelcomeNotice, type Page } from '../../../tools/dsh-web-drive/lib/page.mts'

type Rect = readonly [left: number, top: number, width: number, height: number]
type Point = readonly [left: number, top: number]
/** One element of the home screen outside the input card, or of its fading copy. */
interface Piece {
  readonly rect: Rect
  readonly look: string
  readonly inline: number
}
interface Frame {
  /** Start of the frame, by the clock that animations use. */
  readonly at: number
  readonly phase: string | undefined
  readonly scrollTop: number | null
  readonly card: Rect | null
  readonly cardVisible: boolean
  readonly dockOpacity: number
  readonly dockVisible: boolean
  readonly scrollRange: number
  readonly shadowRoom: number
  readonly dockCapturesAbove: boolean
  readonly cardInteractive: boolean
  readonly floor: number
  readonly surface: { color: string, radius: string, shadow: string, opacity: number } | null
  readonly chrome: readonly number[]
  readonly pieces: readonly Piece[]
  readonly draft: Rect | null
  /** Where the first letter is drawn: in the input area, and in the moving box. */
  readonly draftText: Point | null
  readonly boxText: Point | null
  readonly clipEnd: number | null
  readonly box: Rect | null
  readonly queueHidden: boolean
  readonly messages: readonly { readonly opacity: number, readonly rect: Rect, readonly text: Point | null }[]
  /** Visible rows of the chat, by element. */
  readonly rows: readonly { readonly id: number, readonly top: number }[]
  readonly list: { readonly opacity: number, readonly inline: string } | null
}
/** What DSH does with the chat rows while the box moves and right after it landed. */
type ListMotion =
  /** Nothing: the whole chat fits on screen. */
  | 'still'
  /** It keeps the newest row in view, so rows jump up whenever the reply grows. */
  | 'follows'
  /** It scrolls smoothly by itself, so this plugin leaves the rows alone. */
  | 'scrolls'

const pluginDir = resolve(import.meta.dirname, '..')
const name = '@miorin/dsh-first-message-motion'
const layer = q('.dsh-fmm-layer')
const scroller = q('[data-conversation-scroll]')
const desktop = { width: 1150, height: 750, mobile: false, deviceScaleFactor: 1 }
const labels = {
  zh: { short: '帮我看看这个仓库的结构', followup: '再帮我列出最近的改动', newSession: '新建会话', stop: '停止生成' },
  en: { short: 'Walk me through this repository', followup: 'Now list the recent changes too', newSession: 'New session', stop: 'Stop generating' },
} as const
const long = [
  'Tidy up this repository:',
  '1. List the main directories, what each one is responsible for, and how the parts depend on one another',
  '2. Find the modules without tests and rank them by risk',
  '3. Propose a plan in three steps, each naming the files to change, how to check it, and how to roll it back',
].join('\n')
const scrolledDraft = Array.from({ length: 24 }, (_, index) =>
  `Line ${String(index + 1).padStart(2, '0')}: multiline draft that overflows the docked composer scroll box.`,
).join('\n')
const tallReply = Array.from({ length: 10 }, (_, index) =>
  `Paragraph ${index + 1}: enough prose to give the conversation list real scrollable height for smooth-scroll checks.`,
).join('\n\n')

/**
 * Record what each painted frame shows. The newest resize observer runs after everything else in a frame,
 * right before it is painted; a task after the frame would already see the next change.
 */
const RECORD = `(() => {
  const frames = window.__fmmFrames = []
  const rect = element => {
    if (!element) return null
    const { left, top, width, height } = element.getBoundingClientRect()
    return [left, top, width, height]
  }
  const bubbleRect = element => {
    const outer = rect(element)
    if (!outer) return null
    const bg = getComputedStyle(element).backgroundColor.trim().toLowerCase()
    const child = element.firstElementChild
    if (!child || (bg !== '' && bg !== 'transparent' && bg !== 'rgba(0, 0, 0, 0)')) return outer
    const inner = rect(child)
    const left = Math.max(outer[0], inner[0])
    const top = Math.max(outer[1], inner[1])
    const right = Math.min(outer[0] + outer[2], inner[0] + inner[2])
    const bottom = Math.min(outer[1] + outer[3], inner[1] + inner[3])
    return [left, top, Math.max(0, right - left), Math.max(0, bottom - top)]
  }
  // The copies while they fade, otherwise the originals around the home input card.
  const pieces = () => {
    const copies = [...document.querySelectorAll('.dsh-fmm-chrome *')]
    const seat = document.querySelector('[data-content-phase="hero"] [data-composer-seat]')
    const card = seat?.querySelector('[data-composer-card]')
    const source = copies.length > 0 || !card ? copies
      : [...seat.querySelectorAll('*')].filter(element => !element.contains(card) && !card.contains(element))
    return source.map(element => {
      const style = getComputedStyle(element)
      return {
        rect: rect(element), inline: element.style.length,
        look: [style.fontFamily, style.fontSize, style.fontWeight, style.letterSpacing, style.color, style.fill].join(' / '),
      }
    }).filter(({ rect: [, , width, height] }) => width > 0 && height > 0)
  }
  const letter = element => {
    if (!element) return null
    const texts = document.createTreeWalker(element, NodeFilter.SHOW_TEXT, node => node.data.trim() ? 1 : 2)
    if (!texts.nextNode()) return null
    const range = document.createRange()
    range.setStart(texts.currentNode, 0)
    range.setEnd(texts.currentNode, 1)
    const { left, top } = range.getBoundingClientRect()
    return [left, top]
  }
  const ids = new WeakMap()
  let count = 0
  const idOf = element => {
    if (!ids.has(element)) ids.set(element, count++)
    return ids.get(element)
  }
  // A sticky seat can cut the upper hairline and shadow even when every card rect is correct.
  const shadowRoom = card => {
    const top = card.getBoundingClientRect().top
    let edge = 0
    for (let node = card.parentElement; node; node = node.parentElement) {
      const style = getComputedStyle(node)
      if (style.display !== 'contents' && style.overflowY !== 'visible') {
        edge = Math.max(edge, node.getBoundingClientRect().top)
      }
    }
    return top - edge
  }
  const opacity = element => Number(getComputedStyle(element).opacity)
  const mark = document.body.appendChild(document.createElement('i'))
  const paint = at => {
    const host = document.querySelector('.dsh-fmm-layer')
    const list = document.querySelector('[data-chat-flow]')
    const card = document.querySelector('[data-composer-card]')
    const seat = card?.closest('[data-composer-seat]')
    const bounds = seat?.getBoundingClientRect()
    const hit = offset => bounds && document.elementFromPoint(bounds.left + bounds.width / 2, bounds.top + offset)
    const box = document.querySelector('.dsh-fmm-box')
    const surface = box?.querySelector('.dsh-fmm-surface') ?? card
    const scroll = document.querySelector('[data-conversation-scroll]')
    const texts = [...document.querySelectorAll('.dsh-fmm-text')].sort((a, b) => opacity(b) - opacity(a))
    const inset = host?.style.clipPath.match(/inset\\([^ ]+ [^ ]+ ([-\\d.]+)px/)
    frames.push({
      at,
      phase: document.querySelector('[data-conversation-variant="main"]')?.dataset.contentPhase,
      scrollTop: scroll?.scrollTop ?? null,
      card: rect(card),
      cardVisible: card?.checkVisibility({ opacityProperty: true, visibilityProperty: true }) ?? false,
      dockOpacity: card ? opacity(card.parentElement) : 0,
      dockVisible: card?.parentElement.checkVisibility({ opacityProperty: true, visibilityProperty: true }) ?? false,
      shadowRoom: card ? shadowRoom(card) : 0,
      dockCapturesAbove: seat?.contains(hit(-12)) ?? false,
      cardInteractive: card?.contains(hit(22)) ?? false,
      scrollRange: scroll ? scroll.scrollHeight - scroll.clientHeight : 0,
      floor: scroll?.getBoundingClientRect().bottom ?? 0,
      surface: surface && {
        color: getComputedStyle(surface).backgroundColor,
        radius: getComputedStyle(box ?? card).borderTopLeftRadius,
        shadow: box ? getComputedStyle(box, '::before').boxShadow : getComputedStyle(card).boxShadow,
        opacity: opacity(surface),
      },
      chrome: [...document.querySelectorAll('.dsh-fmm-chrome')].map(opacity),
      pieces: pieces(),
      draft: rect(document.querySelector('[data-input-scroll]')),
      draftText: letter(document.querySelector('[data-composer-input]')),
      boxText: letter(texts[0]),
      clipEnd: host && inset ? host.getBoundingClientRect().bottom - Number(inset[1]) : null,
      box: rect(document.querySelector('.dsh-fmm-box')),
      queueHidden: [...document.querySelectorAll('[data-composer-seat] [data-submission-echo]')]
        .some(element => opacity(element) < 1),
      messages: [...document.querySelectorAll('[data-message-bubble]')]
        .map(element => ({ opacity: opacity(element), rect: bubbleRect(element), text: letter(element) })),
      rows: [...document.querySelectorAll('[data-chat-flow-kind]')]
        .map(element => ({ id: idOf(element), rect: rect(element) }))
        .filter(row => row.rect[3] > 0).map(row => ({ id: row.id, top: row.rect[1] })),
      list: list && { opacity: opacity(list), inline: list.style.transform + list.style.opacity },
    })
  }
  const loop = at => {
    if (window.__fmmFrames !== frames) { mark.remove(); return }
    const observer = new ResizeObserver(() => { observer.disconnect(); paint(at) })
    observer.observe(mark)
    requestAnimationFrame(loop)
  }
  requestAnimationFrame(loop)
})()`

const near = (actual: readonly number[], expected: readonly number[], tolerance: number): boolean =>
  actual.every((value, index) => Math.abs(value - expected[index]) <= tolerance)

/** The longest step that one frame of the flight takes, however long the frame was; see `lib/motion.ts`. */
const LONGEST_STEP = 34
/**
 * Nothing jumps: the speed of `topOf` rises only a little from one frame to the next.
 * @returns the sharpest rise, in pixels per frame at 60 Hz.
 */
function assertSmooth(what: string, frames: readonly Frame[], topOf: (frame: Frame) => number | undefined): number {
  const tops = frames.map(topOf)
  const speeds = frames.slice(1).map((frame, index) => {
    const from = tops[index], to = tops[index + 1]
    if (from === undefined || to === undefined) return 0
    return Math.abs(to - from) * (1000 / 60) / Math.min(LONGEST_STEP, Math.max(1000 / 60, frame.at - frames[index].at))
  })
  const sharpest = Math.max(...speeds.map((speed, index) => speed - (speeds[index - 1] ?? 0)))
  // The curve itself gains up to 2% of the way per frame; a late jump of the target adds its own part.
  const known = tops.filter(top => top !== undefined)
  const way = Math.max(...known) - Math.min(...known)
  assert.ok(sharpest <= Math.max(14, way * 0.03), `${what} jumped: its speed rose by ${sharpest} in one frame, on a way of ${way}`)
  return Math.round(sharpest * 10) / 10
}

async function waitIdle(page: Page, locale: 'zh' | 'en') {
  await page.waitFor(`!document.querySelector(${JSON.stringify(`button[aria-label="${labels[locale].stop}"]`)})`, 15_000)
  await wait(250)
}

async function dismissNotice(page: Page) {
  await dismissWelcomeNotice(page)
}

/** Record frames across `run`, waiting for `ready` (if given) and `settleMs`. */
async function record(page: Page, run: () => Promise<unknown>, ready?: string, settleMs = 1100): Promise<Frame[]> {
  await page.eval(RECORD)
  await run()
  if (ready !== undefined) await page.waitFor(ready, 15_000)
  await wait(settleMs)
  return await page.eval(`(() => { const value = window.__fmmFrames; window.__fmmFrames = undefined; return value })()`) as Frame[]
}

const bubbleCount = (count: number) => `document.querySelectorAll('[data-message-bubble]').length >= ${count}`
const recordFirst = (page: Page, text: string, locale: 'zh' | 'en') =>
  record(page, () => sendMessage(page, text, locale), `Boolean(document.querySelector('[data-chat-flow-kind="user"] [data-message-bubble]'))`, 1200)

function assertFlight(frames: Frame[], motion: ListMotion = 'still') {
  const before = frames[0].messages.length
  const first = frames.findIndex(frame => frame.box !== null)
  assert.ok(first > 0, 'the box appears')
  const flight = frames.slice(first).filter(frame => frame.box !== null)
  const landed = frames[first + flight.length]
  assert.equal(frames[first - 1].phase, before === 0 ? 'hero' : 'active')
  assert.ok(flight.length >= 8, `the move is visible, got ${flight.length} frames`)
  assert.ok(frames.every(frame => !frame.queueHidden), 'queued dock rows stay visible')
  assert.ok(frames.every(frame => frame.messages.slice(0, before).every(message => message.opacity === 1)),
    'earlier messages stay visible throughout the flight')
  assert.ok(frames.every(frame => {
    const newest = frame.messages[before]
    if (before > 0 && newest === undefined) return frame.box === null
    return frame.phase !== 'active' || (frame.box !== null) !== (newest !== undefined && newest.opacity > 0)
  }), 'each frame shows either the box or the new bubble')
  const homeCard = frames[first - 1].card
  const dockedCard = frames.at(-1)!.card
  assert.ok(homeCard !== null, 'the home composer rect was captured before send')
  assert.ok(dockedCard !== null, 'the docked composer is visible at the end')
  const cards = flight.map(frame => frame.card)
  assert.ok(cards.every(card => card !== null), 'the docked composer frame is present during the flight')
  if (before === 0) {
    assert.ok(near(flight[0].box!, homeCard, 0.5), 'the whole home frame leaves from its original bounds')
    assert.deepEqual(flight[0].surface, frames[first - 1].surface, 'the home surface and shadow survive the handoff')
    assert.ok(flight.every(frame => frame.surface?.opacity === 1), 'the moving frame stays solid')
    assert.ok(flight.every(frame => !frame.cardVisible || frame.draftText === null),
      'the old draft never flashes in the dock')
    assert.ok(!flight[0].dockVisible, 'the chat composer and status strip stay hidden at takeoff')
    if (motion === 'still' && landed.scrollRange === 0) {
      assert.ok(flight.every(frame => frame.scrollRange === 0), 'the entrance never extends the scroll range')
    }
    const start = flight.findIndex(frame => frame.dockOpacity === 0 && frame.card![1] >= frame.floor - 1)
    assert.ok(start >= 0, 'the chat composer starts below the viewport')
    assert.ok(flight.slice(0, start).every(frame => !frame.dockVisible), 'the status strip waits for acceptance')
    const rise = flight.slice(start)
    const handoff = frames.slice(first + flight.length, first + flight.length + 5)
    assert.ok(handoff.length >= 3, 'record the frames after the handoff')
    const clearance = Math.min(24, handoff.at(-1)!.shadowRoom)
    assert.ok([...rise, ...handoff].every(frame => frame.shadowRoom >= clearance - 0.5),
      'the upper shadow must not suddenly appear when the flight is removed')
    assert.ok(rise.every(frame => !frame.dockCapturesAbove), 'shadow clearance never blocks clicks in the chat')
    assert.ok(rise.at(-1)!.cardInteractive, 'the settled card accepts input before cleanup')
    assert.ok(handoff.every(frame => frame.dockVisible && frame.dockOpacity === 1 && near(frame.card!, dockedCard, 1)),
      'the dock remains fully visible at rest after cleanup')
    assert.ok(rise.filter(frame => frame.dockOpacity > 0 && frame.dockOpacity < 1).length >= 2, 'the composer fades in')
    for (const [i, frame] of rise.entries()) {
      const previous = rise[Math.max(0, i - 1)]
      const step = Math.max(1000 / 60, frame.at - previous.at)
      const speed = (previous.card![1] - frame.card![1]) * (1000 / 60) / step
      assert.ok(speed <= (frame.floor - dockedCard[1]) * 0.13, `the dock rose too fast: ${speed}px per frame`)
      assert.ok(frame.dockOpacity >= previous.dockOpacity, 'the dock grows clearer without blinking')
      assert.ok(frame.card![1] <= previous.card![1] + 1 && frame.card![1] >= dockedCard[1] - 1,
        'the dock rises without overshoot')
    }
    assert.ok(near(rise.at(-1)!.card!, dockedCard, 1) && rise.at(-1)!.dockOpacity === 1, 'the dock settles before landing')
    assert.ok(flight[0].chrome.length >= 1, 'the home heading and workspace pieces stay visible at the start')
    const home = frames[first - 1].pieces
    const copies = flight[0].pieces
    assert.deepEqual(copies.map(piece => piece.look), home.map(piece => piece.look), 'the copies keep the look of the home pieces')
    assert.ok(copies.every((piece, index) => near(piece.rect, home[index].rect, 1)), 'the copies cover the home pieces')
    // Pinning every computed style (about 1000 per element) stalls the start of the flight.
    const inline = Math.max(...copies.map(piece => piece.inline))
    assert.ok(inline <= 60, `the copies pin only a short list of styles, got ${inline}`)
    assert.ok(flight.every(frame => frame.chrome.every(opacity => opacity >= 0 && opacity <= 1)),
      'the home pieces fade within the flight')
    assert.ok(flight.at(-1)!.chrome.every(opacity => opacity <= 0.05), 'the home pieces have faded out')
  } else {
    assert.ok(cards.every(card => near(card!, dockedCard, 1)), 'later sends leave the docked composer in place')
    assert.ok(flight.every(frame => frame.dockOpacity === 1), 'later sends never replay the entrance')
    assert.ok(flight.every(frame => frame.chrome.length === 0), 'later sends show no home pieces')
  }
  if (before > 0) {
    const draft = frames[first - 1].draft
    assert.ok(draft !== null, 'draft rect captured before send')
    assert.ok(flight.every(frame => frame.clipEnd === null || frame.clipEnd <= draft[1] + draft[3] + 1),
      'the bottom clip stays above the composer toolbar')
  }
  assert.equal(landed.box, null)
  const lastFlight = flight.at(-1)!
  const bubble = lastFlight.messages.at(-1)!
  assert.ok(near(lastFlight.box!, bubble.rect, 0.1), `the last frame draws the box on the bubble, got ${lastFlight.box} and ${bubble.rect}`)
  assert.ok(near(lastFlight.boxText!, bubble.text!, 0.1), `and its text on the text, got ${lastFlight.boxText} and ${bubble.text}`)
  if (motion === 'still') {
    assert.ok(near(landed.messages.at(-1)!.rect, frames.at(-1)!.messages.at(-1)!.rect, 1), 'the bubble stays settled')
  }

  const origin = frames[first - 1]
  assert.ok(near(flight[0].boxText!, origin.draftText!, 0.5),
    `the text leaves from where it was typed, got ${flight[0].boxText} and ${origin.draftText}`)
  const row = origin.rows.at(-1)
  const topOf = (frame: Frame) => frame.rows.find(({ id }) => id === row?.id)?.top
  // A smooth scroll by DSH sets the pace of everything on screen.
  const sharpest = motion === 'scrolls' ? {} : {
    box: assertSmooth('the box', flight, frame => frame.box![1]),
    ...(row === undefined ? {} : { rows: assertSmooth('an earlier row', [origin, ...flight, landed], topOf) }),
  }
  if (row !== undefined && motion !== 'scrolls') {
    assert.ok(topOf(flight[0]) !== undefined && Math.abs(topOf(flight[0])! - row.top) <= 0.5,
      `earlier rows have not moved when the box leaves, got ${topOf(flight[0])} after ${row.top}`)
  }
  assert.ok(flight.every(({ chrome, list }) => Math.min(Math.max(0, ...chrome), list?.opacity ?? 0) <= 0.2),
    'the home pieces and the chat rows never show at the same time')
  assert.deepEqual(frames.at(-1)!.list, { opacity: 1, inline: '' }, 'the chat list gets its own look back')
  return { frames: flight.length, ms: Math.round(landed.at - flight[0].at), sharpest }
}

function assertStill(frames: Frame[], expectBubble = true) {
  const before = frames[0].messages.length
  assert.ok(frames.every(frame => frame.box === null && !frame.queueHidden), 'no box appears and queue stays visible')
  assert.ok(frames.every(frame => frame.chrome.length === 0), 'no home pieces fade when motion does not play')
  assert.ok(frames.every(frame => frame.messages.every(message => message.opacity === 1)), 'bubbles stay visible')
  assert.equal(frames.at(-1)!.messages.length > before, expectBubble)
}

async function blankSession(page: Page, locale: 'zh' | 'en') {
  await clickControl(page, byLabel(labels[locale].newSession, 'button'), 'start a new session')
  await page.waitFor(`Boolean(${q('[data-conversation-variant="main"][data-content-phase="hero"]')}) && Boolean(${q(composer)})`)
  await wait(400)
}

async function setEnabled(page: Page, enabled: boolean, locale: 'zh' | 'en') {
  await openPackage(page, name, locale)
  const control = `${q(packageDetail(name))}?.querySelectorAll('button[role="switch"]')[1]`
  await page.waitFor(`${control} && !${control}.disabled`)
  // The description loads after the switch and pushes it down, so scroll only once its place is settled.
  const place = `Math.round(${control}.getBoundingClientRect().top)`
  let top = await page.eval(place)
  for (let same = 0, step = 0; same < 4 && step < 50; step++) {
    await wait(100)
    const next = await page.eval(place)
    same = next === top ? same + 1 : 0
    top = next
  }
  await page.eval(`${control}.scrollIntoView({ block: 'center', behavior: 'instant' })`)
  await clickControl(page, control, 'switch the component')
  await page.waitFor(`${control}.getAttribute('aria-checked') === '${enabled}' && Boolean(${layer}) === ${enabled}`)
}

async function exercise(page: Page, locale: 'zh' | 'en') {
  await dismissNotice(page)
  const { session } = page
  const { short, followup } = labels[locale]
  const report: Record<string, unknown> = {}

  report.short = assertFlight(await recordFirst(page, short, locale))
  await waitIdle(page, locale)
  report.followupShort = assertFlight(await record(page, () => sendMessage(page, followup, locale), bubbleCount(2)))
  await waitIdle(page, locale)

  // Tall multiline draft that scrolls inside [data-input-scroll].
  await typeMessage(page, scrolledDraft)
  await page.waitFor(`(() => { const d = ${q('[data-input-scroll]')}; return d && d.scrollHeight > d.clientHeight })()`)
  await wait(150)
  const sendButton = byLabel(fixtureText(locale).send, 'button:not(:disabled)')
  report.followupScrolled = assertFlight(await record(page, () => page.click(sendButton), bubbleCount(3)), 'follows')
  await waitIdle(page, locale)

  await blankSession(page, locale)
  report.long = assertFlight(await recordFirst(page, long, locale))

  // A theme that styles the home pieces through an ancestor, which the copies no longer have.
  const theme = `[data-content-phase="hero"] [data-composer-seat] span:not([data-composer-input] *) { font-family: Georgia; font-weight: 300; letter-spacing: -0.5px }`
  await page.eval(`{ const style = document.createElement('style'); style.id = 'fmm-theme'
    style.textContent = ${JSON.stringify(theme)}; document.head.append(style) }`)
  await blankSession(page, locale)
  report.themed = assertFlight(await recordFirst(page, short, locale))
  await page.eval(`document.querySelector('#fmm-theme').remove()`)

  await blankSession(page, locale)
  await session.send('Emulation.setCPUThrottlingRate', { rate: 4 })
  report.slow = assertFlight(await recordFirst(page, short, locale))
  await session.send('Emulation.setCPUThrottlingRate', { rate: 1 })

  await blankSession(page, locale)
  await session.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  assertStill(await recordFirst(page, short, locale))
  await waitIdle(page, locale)
  assertStill(await record(page, () => sendMessage(page, followup, locale), bubbleCount(2)))
  await session.send('Emulation.setEmulatedMedia', { features: [] })

  await setEnabled(page, false, locale)
  await blankSession(page, locale)
  assertStill(await recordFirst(page, short, locale))
  await waitIdle(page, locale)
  assertStill(await record(page, () => sendMessage(page, followup, locale), bubbleCount(2)))

  await setEnabled(page, true, locale)
  await blankSession(page, locale)
  await session.send('Emulation.setDeviceMetricsOverride', { ...desktop, width: 480 })
  await wait(500)
  report.narrow = assertFlight(await recordFirst(page, short, locale))
  await waitIdle(page, locale)
  report.followupNarrow = assertFlight(await record(page, () => sendMessage(page, followup, locale), bubbleCount(2)))
  await session.send('Emulation.setDeviceMetricsOverride', desktop)

  assert.equal(await page.eval(`${layer}.childElementCount`), 0, 'nothing is left in the layer')
  console.log(locale, JSON.stringify(report))
}

/** Exercise smooth scrolling (collapseTiming: next-input), running-turn queuing, and steering. */
async function exerciseSmoothAndBusy(page: Page) {
  await dismissNotice(page)
  const report: Record<string, unknown> = {}

  // Start a slow turn (1800ms reply), queue with Enter, then steer with Cmd/Ctrl+Enter while running.
  await sendMessage(page, '第一条消息开启运行中的回合', 'zh')
  await page.waitFor(bubbleCount(1), 15_000)
  await wait(550)
  await typeMessage(page, '运行中按回车排队')
  await wait(80)
  assertStill(await record(page, () => page.key('Enter'), undefined, 350), false)
  await page.waitFor(`document.querySelectorAll('[data-composer-seat] li').length >= 1`, 5_000)

  await typeMessage(page, '运行中插话引导消息')
  await wait(80)
  const modifiers = process.platform === 'darwin' ? 4 : 2
  const steerFrames = await record(page, async () => {
    for (const type of ['rawKeyDown', 'keyUp'] as const) {
      await page.session.send('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers })
    }
  }, bubbleCount(2), 950)
  report.steer = assertFlight(steerFrames, 'scrolls')

  // Let the running turn and queued follow-up finish so the multi-paragraph replies create scrollable height.
  await wait(2500)
  await waitIdle(page, 'zh')
  await page.waitFor(`(() => { const s = ${scroller}; return s && s.scrollHeight > s.clientHeight + 400 })()`, 15_000)
  const count = await page.eval(`document.querySelectorAll('[data-message-bubble]').length`) as number

  await page.eval(`${scroller}.scrollTop = ${scroller}.scrollHeight`)
  await wait(250)
  report.smoothBottom = assertFlight(
    await record(page, () => sendMessage(page, '底部平滑滚动落点核对', 'zh'), bubbleCount(count + 1), 1200),
    'scrolls',
  )
  await waitIdle(page, 'zh')

  await page.eval(`${scroller}.scrollTop = 0`)
  await wait(350)
  const smoothTopFrames = await record(page, () => sendMessage(page, '滚动到顶部后再发送不向下掉出屏幕', 'zh'), bubbleCount(count + 2), 1200)
  assertStill(smoothTopFrames)
  const stops = new Set(smoothTopFrames.map(frame => Math.round(frame.scrollTop ?? 0)))
  assert.ok(stops.size > 3, `expected smooth scroll trajectory, got ${stops.size} stops`)
  report.smoothFromTop = { scrollStops: stops.size }

  assert.equal(await page.eval(`${layer}.childElementCount`), 0, 'nothing is left in the layer')
  console.log('smooth+busy', JSON.stringify(report))
}

/** Exercise a chat that fills the screen, with a reply that arrives while the message is still on its way. */
async function exerciseFastReply(page: Page) {
  await dismissNotice(page)
  await recordFirst(page, labels.zh.short, 'zh')
  await waitIdle(page, 'zh')
  const report: unknown[] = []
  let lateJumps = 0
  for (let count = 2; count <= 6; count++) {
    const frames = await record(page, () => sendMessage(page, labels.zh.followup, 'zh'), bubbleCount(count))
    report.push(assertFlight(frames, 'follows'))
    const stops = frames.filter(frame => frame.box !== null).slice(4).map(frame => frame.scrollTop!)
    if (Math.max(...stops) - Math.min(...stops) > 20) lateJumps++
    await waitIdle(page, 'zh')
  }
  assert.ok(lateJumps >= 2, `the reply must scroll the chat during some of the flights, got ${lateJumps}`)
  console.log('fast reply', JSON.stringify({ lateJumps, report }))
}

function runProfile(
  prefix: string, theme: 'light' | 'dark', locale: 'zh' | 'en',
  pilot: DisposableWebProfileOptions['environment'], run: (page: Page) => Promise<void>,
) {
  return runDisposableWebProfile(
    {
      prefix,
      plugins: [pluginDir],
      prebuilt: existsSync(join(pluginDir, 'client.js')),
      theme,
      locale,
      viewport: desktop,
      environment: pilot,
    },
    ({ page }) => run(page),
  )
}

// The profiles are independent, so they run at the same time.
const outcomes = await Promise.allSettled([
  ...(['zh', 'en'] as const).map(locale => runProfile(
    'dsh-first-message-motion-', locale === 'zh' ? 'light' : 'dark', locale,
    { model: { replyDelayMs: 500 } }, page => exercise(page, locale),
  )),
  runProfile('dsh-first-message-motion-smooth-', 'light', 'zh', {
    model: { reply: tallReply, replyDelayMs: 1800 },
    async seed({ home }) {
      await appendFile(join(home, 'profiles/web/cordis.patch.yml'), `- id: ui-chat
  name: '@deepseek-ai/dsh-client-ui-chat'
  config:
    collapseTiming: next-input
`)
    },
  }, exerciseSmoothAndBusy),
  runProfile('dsh-first-message-motion-fast-', 'light', 'zh', { model: { replyDelayMs: 200 } }, exerciseFastReply),
])
// Throwing only now lets the other profiles stop their DSH and browser first.
const failures = outcomes.flatMap(outcome => outcome.status === 'rejected' ? [outcome.reason] : [])
if (failures.length > 0) throw new AggregateError(failures, `${failures.length} of ${outcomes.length} profiles failed`)
