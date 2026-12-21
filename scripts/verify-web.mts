// Optional integration test in default-workspace. Uses a temporary DSH profile and a loopback model.
import assert from 'node:assert/strict'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { clickControl, composer, openPackage, packageDetail, prepare, q, sendMessage, withEnvironment } from '../../../packages/dsh-plugin-shots/dist/index.js'
import { byLabel, open, type Page } from '../../../tools/dsh-web-drive/lib/page.mts'

type Rect = readonly [left: number, top: number, width: number, height: number]
interface Frame {
  readonly at: number
  readonly phase: string | undefined
  readonly box: Rect | null
  readonly messages: readonly { readonly opacity: number, readonly rect: Rect }[]
}

const pluginDir = resolve(import.meta.dirname, '..')
const name = '@miorin/dsh-first-message-motion'
const layer = q('.dsh-fmm-layer')
const desktop = { width: 1150, height: 750, mobile: false, deviceScaleFactor: 1 }
const labels = {
  zh: { short: '帮我看看这个仓库的结构', newSession: '新建会话' },
  en: { short: 'Walk me through this repository', newSession: 'New session' },
} as const
const long = [
  'Tidy up this repository:',
  '1. List the main directories, what each one is responsible for, and how the parts depend on one another',
  '2. Find the modules without tests and rank them by risk',
  '3. Propose a plan in three steps, each naming the files to change, how to check it, and how to roll it back',
].join('\n')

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
    frames.push({
      at: performance.now(),
      phase: document.querySelector('[data-conversation-variant="main"]')?.dataset.contentPhase,
      box: rect(document.querySelector('.dsh-fmm-box')),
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

/** Send the first message of the open blank Session and return the recorded frames. */
async function record(page: Page, text: string, locale: 'zh' | 'en'): Promise<Frame[]> {
  await page.eval(RECORD)
  await sendMessage(page, text, locale)
  await page.waitFor(`Boolean(document.querySelector('[data-chat-flow-kind="user"] [data-message-bubble]'))`, 15_000)
  await wait(1200)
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

function assertStill(frames: Frame[]) {
  assert.ok(frames.every(frame => frame.box === null), 'no box appears')
  assert.ok(frames.every(frame => frame.phase !== 'active' || frame.messages.some(message => message.opacity === 1)),
    'the message shows at once')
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
  await page.waitFor(`Boolean(${q(composer)})`, 30_000)
  await wait(700)
  const proceed = `[...document.querySelectorAll('button')].find(b => /^(继续|Continue)$/.test(b.innerText))`
  if (await page.eval(`Boolean(${proceed})`)) {
    await page.click(proceed)
    await wait(450)
  }
  const { session } = page
  const { short } = labels[locale]
  const report: Record<string, unknown> = {}
  report.short = assertFlight(await record(page, short, locale))

  await blankSession(page, locale)
  report.long = assertFlight(await record(page, long, locale))

  await blankSession(page, locale)
  await session.send('Emulation.setCPUThrottlingRate', { rate: 4 })
  report.slow = assertFlight(await record(page, short, locale))
  await session.send('Emulation.setCPUThrottlingRate', { rate: 1 })

  await blankSession(page, locale)
  await session.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  assertStill(await record(page, short, locale))
  await session.send('Emulation.setEmulatedMedia', { features: [] })

  await setEnabled(page, false, locale)
  await blankSession(page, locale)
  assertStill(await record(page, short, locale))
  await setEnabled(page, true, locale)
  await blankSession(page, locale)
  await session.send('Emulation.setDeviceMetricsOverride', { ...desktop, width: 480 })
  await wait(500)
  report.narrow = assertFlight(await record(page, short, locale))
  await session.send('Emulation.setDeviceMetricsOverride', desktop)

  assert.equal(await page.eval(`${layer}.childElementCount`), 0, 'nothing is left in the layer')
  assert.deepEqual(page.errors(), { consoleErrors: [], exceptions: [], logErrors: [] })
  console.log(locale, JSON.stringify(report))
}

// The two profiles are independent, so they run at the same time.
await Promise.all((['zh', 'en'] as const).map(async locale => {
  const theme = locale === 'zh' ? 'light' : 'dark'
  const parent = await realpath(tmpdir())
  const root = await mkdtemp(join(parent, 'dsh-first-message-motion-'))
  const home = join(root, 'home'), workspace = join(root, 'workspace')
  try {
    await prepare(home, workspace, pluginDir, false)
    await withEnvironment({ home, workspace }, { model: { replyDelayMs: 500 } }, theme, locale, async url => {
      const page = await open(url, { scheme: theme, viewport: desktop })
      try { await exercise(page, locale) } finally { await page.close() }
    })
  } finally {
    assert.equal(dirname(root), parent)
    assert.equal(await realpath(root), root)
    await rm(root, { recursive: true, force: true })
  }
}))
