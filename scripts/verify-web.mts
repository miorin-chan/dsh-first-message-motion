// Optional integration test in default-workspace. Uses a temporary DSH profile and a loopback model.
import assert from 'node:assert/strict'
import { appendFile, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import {
  clickControl, composer, openPackage, packageDetail, prepare, q, sendMessage, typeMessage, withEnvironment,
} from '../../../packages/dsh-plugin-shots/dist/index.js'
import { byLabel, open, type Page } from '../../../tools/dsh-web-drive/lib/page.mts'

type Rect = readonly [left: number, top: number, width: number, height: number]
interface Frame {
  readonly at: number
  readonly phase: string | undefined
  readonly scrollTop: number | null
  readonly draft: Rect | null
  readonly clipEnd: number | null
  readonly box: Rect | null
  readonly queueHidden: boolean
  readonly messages: readonly { readonly opacity: number, readonly rect: Rect }[]
}

const pluginDir = resolve(import.meta.dirname, '..')
const name = '@miorin/dsh-first-message-motion'
const layer = q('.dsh-fmm-layer')
const desktop = { width: 1150, height: 750, mobile: false, deviceScaleFactor: 1 }
const labels = {
  zh: {
    short: '帮我看看这个仓库的结构',
    followup: '再帮我列出最近的改动',
    newSession: '新建会话',
    stop: '停止生成',
  },
  en: {
    short: 'Walk me through this repository',
    followup: 'Now list the recent changes too',
    newSession: 'New session',
    stop: 'Stop generating',
  },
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

/** Record what each painted frame shows. The message channel runs after the frame's own callbacks. */
const RECORD = `(() => {
  const frames = window.__fmmFrames = []
  const rect = element => {
    if (!element) return null
    const { left, top, width, height } = element.getBoundingClientRect()
    return [left, top, width, height]
  }
  const channel = new MessageChannel()
  channel.port1.onmessage = () => {
    if (window.__fmmFrames !== frames) return
    const host = document.querySelector('.dsh-fmm-layer')
    const scroller = document.querySelector('[data-conversation-scroll]')
    const inset = host?.style.clipPath.match(/inset\\([^ ]+ [^ ]+ ([-\\d.]+)px/)
    const clipEnd = host && inset ? host.getBoundingClientRect().bottom - Number(inset[1]) : null
    frames.push({
      at: performance.now(),
      phase: document.querySelector('[data-conversation-variant="main"]')?.dataset.contentPhase,
      scrollTop: scroller ? scroller.scrollTop : null,
      draft: rect(document.querySelector('[data-input-scroll]')),
      clipEnd,
      box: rect(document.querySelector('.dsh-fmm-box')),
      queueHidden: [...document.querySelectorAll('[data-composer-seat] [data-submission-echo]')]
        .some(element => Number(getComputedStyle(element).opacity) < 1),
      messages: [...document.querySelectorAll('[data-message-bubble]')]
        .map(element => ({ opacity: Number(getComputedStyle(element).opacity), rect: rect(element) })),
    })
  }
  const loop = () => {
    if (window.__fmmFrames !== frames) return
    channel.port2.postMessage(0)
    requestAnimationFrame(loop)
  }
  loop()
})()`

const near = (actual: Rect, expected: Rect, tolerance: number): boolean =>
  actual.every((value, index) => Math.abs(value - expected[index]) <= tolerance)

async function waitIdle(page: Page, locale: 'zh' | 'en') {
  const stop = JSON.stringify(`button[aria-label="${labels[locale].stop}"]`)
  await page.waitFor(`!document.querySelector(${stop})`, 15_000)
  await wait(250)
}

async function dismissNotice(page: Page) {
  await page.waitFor(`Boolean(${q(composer)})`, 30_000)
  await wait(700)
  const proceed = `[...document.querySelectorAll('button')].find(b => /^(继续|Continue)$/.test(b.innerText))`
  if (await page.eval(`Boolean(${proceed})`)) {
    await page.click(proceed)
    await wait(450)
  }
}

/** Send the first message of the open blank Session and return the recorded frames. */
async function record(page: Page, text: string, locale: 'zh' | 'en'): Promise<Frame[]> {
  await page.eval(RECORD)
  await sendMessage(page, text, locale)
  await page.waitFor(`Boolean(document.querySelector('[data-chat-flow-kind="user"] [data-message-bubble]'))`, 15_000)
  await wait(1200)
  const frames = await page.eval(`(() => { const value = window.__fmmFrames; window.__fmmFrames = undefined; return value })()`)
  return frames as Frame[]
}

/** Run an action in an active conversation, optionally waiting for a new bubble, and return the recorded frames. */
async function recordActive(page: Page, run: () => Promise<void>, expectCount?: number, settleMs = 1000): Promise<Frame[]> {
  await page.eval(RECORD)
  await run()
  if (expectCount !== undefined) {
    await page.waitFor(`document.querySelectorAll('[data-message-bubble]').length >= ${expectCount}`, 15_000)
  }
  await wait(settleMs)
  const frames = await page.eval(`(() => { const value = window.__fmmFrames; window.__fmmFrames = undefined; return value })()`)
  return frames as Frame[]
}

function assertFlight(frames: Frame[]) {
  const first = frames.findIndex(frame => frame.box !== null)
  assert.ok(first > 0, 'the box appears')
  const flight = frames.slice(first).filter(frame => frame.box !== null)
  const landed = frames[first + flight.length]
  assert.equal(frames[first - 1].phase, 'hero')
  assert.ok(flight.length >= 8, `the move is visible, got ${flight.length} frames`)
  assert.ok(frames.every(frame => frame.phase !== 'active' || (frame.box !== null)
    !== frame.messages.some(message => message.opacity > 0)), 'each chat frame shows either the box or the message')
  assert.equal(landed.box, null)
  assert.ok(near(flight.at(-1)!.box!, landed.messages[0].rect, 2), 'the box ends on the message')
  assert.ok(near(landed.messages[0].rect, frames.at(-1)!.messages[0].rect, 1), 'the message stays where it landed')
  return { frames: flight.length, ms: Math.round(landed.at - flight[0].at) }
}

function assertFollowupFlight(frames: Frame[], { scrolling = false } = {}) {
  const beforeCount = frames[0].messages.length
  assert.ok(beforeCount >= 1, 'there is an earlier message')
  const first = frames.findIndex(frame => frame.box !== null)
  assert.ok(first > 0, 'the box appears for the follow-up')
  const flight = frames.slice(first).filter(frame => frame.box !== null)
  const landed = frames[first + flight.length]
  assert.equal(frames[first - 1].phase, 'active')
  assert.ok(flight.length >= 8, `the follow-up move is visible, got ${flight.length} frames`)
  assert.ok(frames.every(frame => !frame.queueHidden), 'queued dock rows stay visible')
  assert.ok(frames.every(frame => frame.messages.slice(0, beforeCount).every(message => message.opacity === 1)),
    'earlier messages stay visible throughout the flight')
  // Every frame once the new bubble mounts shows either the stand-in or the new bubble, never both or neither.
  assert.ok(frames.every(frame => {
    const newest = frame.messages.at(beforeCount)
    if (newest === undefined) return frame.box === null
    return (frame.box !== null) !== (newest.opacity > 0)
  }), 'each frame shows either the box or the new bubble')
  const draftBefore = frames[first - 1].draft
  assert.ok(draftBefore !== null, 'draft rect captured before send')
  const draftBottom = draftBefore[1] + draftBefore[3]
  assert.ok(flight.every(frame => frame.clipEnd === null || frame.clipEnd <= draftBottom + 1),
    'the bottom clip stays above the composer toolbar')
  assert.equal(landed.box, null)
  const lastFlight = flight.at(-1)!
  assert.ok(near(lastFlight.box!, lastFlight.messages.at(-1)!.rect, 2), 'the box meets the new bubble on its last frame')
  if (!scrolling) {
    assert.ok(near(lastFlight.box!, landed.messages.at(-1)!.rect, 2), 'the handover matches without jumping')
    assert.ok(near(landed.messages.at(-1)!.rect, frames.at(-1)!.messages.at(-1)!.rect, 1), 'the bubble stays settled')
  }
  return { frames: flight.length, ms: Math.round(landed.at - flight[0].at) }
}

function assertStill(frames: Frame[]) {
  assert.ok(frames.every(frame => frame.box === null), 'no box appears')
  assert.ok(frames.every(frame => frame.phase !== 'active' || frame.messages.some(message => message.opacity === 1)),
    'the message shows at once')
}

function assertFollowupStill(frames: Frame[], expectNewBubble: boolean) {
  const beforeCount = frames[0].messages.length
  assert.ok(frames.every(frame => frame.box === null), 'no box appears for the follow-up')
  assert.ok(frames.every(frame => !frame.queueHidden), 'queued dock rows stay visible')
  assert.ok(frames.every(frame => frame.messages.every(message => message.opacity === 1)), 'every bubble stays visible')
  if (expectNewBubble) {
    assert.ok(frames.at(-1)!.messages.length > beforeCount, 'the follow-up bubble appeared')
  } else {
    assert.equal(frames.at(-1)!.messages.length, beforeCount, 'queued send did not mount a chat bubble')
  }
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

  report.short = assertFlight(await record(page, short, locale))
  await waitIdle(page, locale)
  report.followupShort = assertFollowupFlight(
    await recordActive(page, () => sendMessage(page, followup, locale), 2),
  )
  await waitIdle(page, locale)

  // Tall multiline draft that scrolls inside [data-input-scroll].
  await typeMessage(page, scrolledDraft)
  await page.waitFor(`(() => { const d = document.querySelector('[data-input-scroll]'); return d && d.scrollHeight > d.clientHeight })()`)
  await wait(150)
  const sendButton = byLabel(locale === 'zh' ? '发送消息' : 'Send message', 'button:not(:disabled)')
  report.followupScrolled = assertFollowupFlight(
    await recordActive(page, () => page.click(sendButton).then(() => {}), 3),
    { scrolling: true },
  )
  await waitIdle(page, locale)

  await blankSession(page, locale)
  report.long = assertFlight(await record(page, long, locale))

  await blankSession(page, locale)
  await session.send('Emulation.setCPUThrottlingRate', { rate: 4 })
  report.slow = assertFlight(await record(page, short, locale))
  await session.send('Emulation.setCPUThrottlingRate', { rate: 1 })

  await blankSession(page, locale)
  await session.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  assertStill(await record(page, short, locale))
  await waitIdle(page, locale)
  assertFollowupStill(await recordActive(page, () => sendMessage(page, followup, locale), 2), true)
  await session.send('Emulation.setEmulatedMedia', { features: [] })

  await setEnabled(page, false, locale)
  await blankSession(page, locale)
  assertStill(await record(page, short, locale))
  await waitIdle(page, locale)
  assertFollowupStill(await recordActive(page, () => sendMessage(page, followup, locale), 2), true)

  await setEnabled(page, true, locale)
  await blankSession(page, locale)
  await session.send('Emulation.setDeviceMetricsOverride', { ...desktop, width: 480 })
  await wait(500)
  report.narrow = assertFlight(await record(page, short, locale))
  await waitIdle(page, locale)
  report.followupNarrow = assertFollowupFlight(
    await recordActive(page, () => sendMessage(page, followup, locale), 2),
  )
  await session.send('Emulation.setDeviceMetricsOverride', desktop)

  assert.equal(await page.eval(`${layer}.childElementCount`), 0, 'nothing is left in the layer')
  assert.deepEqual(page.errors(), { consoleErrors: [], exceptions: [], logErrors: [] })
  console.log(locale, JSON.stringify(report))
}

/** Exercise smooth scrolling (collapseTiming: next-input), running-turn queuing, and steering. */
async function exerciseSmoothAndBusy(page: Page) {
  await dismissNotice(page)
  const report: Record<string, unknown> = {}

  // 1. Start a slow turn (1800ms reply), then queue with Enter and steer with Cmd/Ctrl+Enter while running.
  await sendMessage(page, '第一条消息开启运行中的回合', 'zh')
  await page.waitFor(`document.querySelectorAll('[data-message-bubble]').length >= 1`, 15_000)
  await wait(550)
  await typeMessage(page, '运行中按回车排队')
  await wait(80)
  assertFollowupStill(await recordActive(page, () => page.key('Enter'), undefined, 350), false)
  await page.waitFor(`document.querySelectorAll('[data-composer-seat] li').length >= 1`, 5_000)

  await typeMessage(page, '运行中插话引导消息')
  await wait(80)
  const modifiers = process.platform === 'darwin' ? 4 : 2
  const steerFrames = await recordActive(page, async () => {
    await page.session.send('Input.dispatchKeyEvent', {
      type: 'rawKeyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers,
    })
    await page.session.send('Input.dispatchKeyEvent', {
      type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers,
    })
  }, 2, 950)
  report.steer = assertFollowupFlight(steerFrames, { scrolling: true })

  // Wait for the running turn and queued follow-up to finish; the multi-paragraph replies make the chat scrollable.
  await wait(2500)
  await waitIdle(page, 'zh')
  await page.waitFor(`(() => { const s = document.querySelector('[data-conversation-scroll]'); return s && s.scrollHeight > s.clientHeight + 400 })()`, 15_000)
  const countBeforeSmooth = await page.eval(`document.querySelectorAll('[data-message-bubble]').length`) as number

  // 2. At the bottom with next-input collapseTiming, sending triggers smooth scroll and flies to the bubble.
  await page.eval(`(() => { const s = document.querySelector('[data-conversation-scroll]'); s.scrollTop = s.scrollHeight })()`)
  await wait(250)
  const smoothBottomFrames = await recordActive(
    page,
    () => sendMessage(page, '底部平滑滚动落点核对', 'zh'),
    countBeforeSmooth + 1,
    1200,
  )
  report.smoothBottom = assertFollowupFlight(smoothBottomFrames, { scrolling: true })
  await waitIdle(page, 'zh')

  // 3. Scrolled to the top with next-input collapseTiming, the new bubble starts off-screen below so flight skips cleanly.
  await page.eval(`(() => { const s = document.querySelector('[data-conversation-scroll]'); s.scrollTop = 0 })()`)
  await wait(350)
  const smoothTopFrames = await recordActive(
    page,
    () => sendMessage(page, '滚动到顶部后再发送不向下掉出屏幕', 'zh'),
    countBeforeSmooth + 2,
    1200,
  )
  assertFollowupStill(smoothTopFrames, true)
  const topScrollValues = new Set(smoothTopFrames.map(frame => Math.round(frame.scrollTop ?? 0)))
  assert.ok(topScrollValues.size > 3, `expected smooth scroll trajectory, got ${topScrollValues.size} stops`)
  report.smoothFromTop = { scrollStops: topScrollValues.size }

  assert.equal(await page.eval(`${layer}.childElementCount`), 0, 'nothing is left in the layer')
  assert.deepEqual(page.errors(), { consoleErrors: [], exceptions: [], logErrors: [] })
  console.log('smooth+busy', JSON.stringify(report))
}

async function runProfile(
  prefix: string,
  theme: 'light' | 'dark',
  locale: 'zh' | 'en',
  pilot: Parameters<typeof withEnvironment>[1],
  run: (page: Page) => Promise<void>,
) {
  const parent = await realpath(tmpdir())
  const root = await mkdtemp(join(parent, prefix))
  const home = join(root, 'home'), workspace = join(root, 'workspace')
  try {
    await prepare(home, workspace, pluginDir, false)
    await withEnvironment({ home, workspace }, pilot, theme, locale, async url => {
      const page = await open(url, { scheme: theme, viewport: desktop })
      try { await run(page) } finally { await page.close() }
    })
  } finally {
    assert.equal(dirname(root), parent)
    assert.equal(await realpath(root), root)
    await rm(root, { recursive: true, force: true })
  }
}

const tallReply = Array.from({ length: 10 }, (_, index) =>
  `Paragraph ${index + 1}: enough prose to give the conversation list real scrollable height for smooth-scroll checks.`,
).join('\n\n')

// The profiles are independent, so they run at the same time.
await Promise.all([
  ...(['zh', 'en'] as const).map(locale =>
    runProfile(
      'dsh-first-message-motion-',
      locale === 'zh' ? 'light' : 'dark',
      locale,
      { model: { replyDelayMs: 500 } },
      page => exercise(page, locale),
    )),
  runProfile(
    'dsh-first-message-motion-smooth-',
    'light',
    'zh',
    {
      model: { reply: tallReply, replyDelayMs: 1800 },
      async seed({ home }) {
        await appendFile(join(home, 'profiles/web/cordis.patch.yml'), `- id: ui-chat
  name: '@deepseek-ai/dsh-client-ui-chat'
  config:
    collapseTiming: next-input
`)
      },
    },
    exerciseSmoothAndBusy,
  ),
])
