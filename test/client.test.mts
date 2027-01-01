import assert from 'node:assert/strict'
import { after, afterEach, beforeEach, test } from 'node:test'
import {
  createTestContext,
  installDomEnvironment,
  loadClientBundle,
} from '@miorin/dsh-plugin-test-kit'

const SESSION = 'session-1'
const CARD = [300, 400, 700, 120]
const DOCKED = [300, 620, 700, 100]
const BUBBLE = [860, 90, 180, 42]

const dom = installDomEnvironment({ fromUrl: import.meta.url })
const { window, document } = dom
after(() => dom.restore())

// jsdom has no layout: elements report the rectangle in `data-rect`, moved by the shift of the list around them.
const rectOf = element => {
  const [left, top, width, height] = (element.dataset?.rect ?? '0,0,0,0').split(',').map(Number)
  const shift = Number(element.closest('[data-chat-flow]')?.style.transform.match(/translateY\((.+)px\)/u)?.[1] ?? 0)
  return { left, top: top + shift, width, height }
}
window.Element.prototype.getBoundingClientRect = function () { return rectOf(this) }
window.Element.prototype.animate = () => ({})
Object.defineProperty(window.HTMLElement.prototype, 'innerText', { get() { return this.textContent } })
let hidden = false
Object.defineProperty(window.document, 'hidden', { get: () => hidden })

// A resize observer runs after the frame's own callbacks; `resize` delivers one to the live observers.
const observers = new Set<() => void>()
globalThis.ResizeObserver = class {
  readonly callback: () => void
  constructor(callback: () => void) { this.callback = callback }
  observe() { observers.add(this.callback) }
  unobserve() {}
  disconnect() { observers.delete(this.callback) }
} as unknown as typeof ResizeObserver
const resize = () => { for (const callback of [...observers]) callback() }

globalThis.devicePixelRatio = 2

let frames = []
const requestFrame = callback => { frames.push(callback); return callback }
const cancelFrame = callback => { frames = frames.filter(item => item !== callback) }
globalThis.requestAnimationFrame = requestFrame
globalThis.cancelAnimationFrame = cancelFrame
window.requestAnimationFrame = requestFrame
window.cancelAnimationFrame = cancelFrame
let now = 0
function frame(ms = 16) {
  now += ms
  const due = frames
  frames = []
  for (const callback of due) callback(now)
}

const bundle = loadClientBundle(new URL('../client.js', import.meta.url), {
  expectedId: '@miorin/dsh-first-message-motion',
})
const plugin = bundle.plugin
const { createElement } = bundle.react

const $ = selector => document.querySelector(selector)
const ghost = () => $('.dsh-fmm-box')
const bubbleOpacity = () => getComputedStyle($('[data-message-bubble]')).opacity

/** One host page: the shell overlay, the home composer, and the state DSH drives them with. */
function mount({ variant = 'main', text = 'Hello there', reduced = false, visibleDock = false } = {}) {
  const media = () => ({ matches: reduced })
  globalThis.matchMedia = media
  window.matchMedia = media
  const ctx = createTestContext()
  plugin.apply(ctx)
  const Layer = ctx.slots.require('shell.overlay').component
  const Probe = ctx.slots.require('conversation.input.overlay').component
  const message = (kind, rect, key = kind) => createElement('div', {
    key,
    ...(kind === 'echo'
      ? { 'data-submission-echo': '' }
      : kind === 'pending-steering'
        ? { 'data-pending-steering': '' }
        : { 'data-chat-flow-kind': kind === 'steering' ? 'steering' : 'user' }),
  }, createElement('div', { 'data-message-bubble': '', 'data-rect': rect.join() }, text),
  createElement('time', null, '02:28'))
  function Page({
    blank = true, phase = 'plain', inbox = emptyInbox, bubble, earlier = false, away = false, queuedEcho = false,
    history, nativeMotion = false,
  }) {
    const session = { blank, inbox }
    return createElement('main', null,
      createElement(Layer),
      createElement('section', {
        'data-conversation-variant': variant,
        'data-conversation-session': away ? 'session-2' : SESSION,
        'data-content-phase': blank ? 'hero' : 'active',
      }, createElement('div', { 'data-conversation-scroll': '', 'data-rect': '280,76,860,674' },
        createElement('div', { 'data-chat-flow': '', 'data-chat-motion': nativeMotion ? '' : undefined },
          earlier && message('node', [900, 20, 140, 42], 'earlier'),
          history !== undefined && createElement('div', {
            key: 'history', 'data-chat-flow-kind': 'turn-tail', 'data-rect': `380,${history},680,32`,
          }),
          bubble && message(bubble.kind, bubble.rect ?? BUBBLE)),
        createElement('div', { 'data-composer-seat': '', 'data-rect': blank ? '280,275,860,240' : '280,620,860,130' },
          blank && createElement('div', { key: 'hero-title', 'data-hero-title': '', 'data-rect': '300,330,700,40' }, 'Headline'),
          blank && createElement('div', { key: 'hero-workspace', 'data-hero-workspace': '', 'data-rect': '300,376,700,24' }, 'Workspace'),
          queuedEcho && createElement('ul', null, createElement('li', { 'data-submission-echo': '' }, 'Queued')),
          createElement('div', { 'data-composer-card': '', 'data-rect': (blank ? CARD : DOCKED).join() },
            createElement('div', { 'data-input-scroll': '', 'data-rect': blank ? '300,408,696,56' : '300,628,696,36' },
              createElement('div', { 'data-composer-input': '', 'data-rect': '316,414,668,24' }, blank || phase === 'sending' ? text : ''),
              createElement('div', { 'data-composer-placeholder': '', 'data-rect': '316,414,668,24' }, 'Placeholder')),
            createElement(Probe, {
              sessionId: SESSION, useSession: select => select(session), useInput: select => select({ phase, draft: blank || phase === 'sending' ? text : '' }),
            })),
          visibleDock && createElement('div', { 'data-composer-dock': '', 'data-rect': '300,720,700,26' })))))
  }
  const roots = bundle.createRootManager()
  const mounted = roots.mount(createElement(Page, {}))
  const render = props => mounted.rerender(createElement(Page, props))
  return {
    slots: ctx.slots,
    services: {
      get: (name: string) => ctx.get(name),
      set: ctx.setService,
    },
    render,
    unload: () => {
      ctx.disposeSync()
      ctx.assertClean()
    },
    unmount: () => { roots.unmountAll() },
  }
}

const emptyInbox = { queue: [], admitting: [], steering: [], latestLocalChat: null }
const transcript = {
  ...emptyInbox, admitting: [{ requestId: 'request-1' }], latestLocalChat: { requestId: 'request-1', steers: false },
}
let page
beforeEach(() => { hidden = false; frames = [] })
afterEach(() => { page?.unmount(); page?.unload(); page = undefined })

function send(options) {
  page = mount(options)
  page.render({ phase: 'sending' })
  assert.ok(!ghost(), 'sending alone changes nothing on screen')
  page.render({ blank: false, inbox: transcript, bubble: { kind: 'echo' } })
}

test('registers one probe and one layer, and releases both', () => {
  page = mount()
  assert.ok(page.slots.has('conversation.input.overlay'))
  assert.ok(page.slots.has('shell.overlay'))
  assert.equal(page.slots.size, 2)
  assert.ok(page.services.get('firstMessageMotion'))
  page.unmount()
  page.unload()
  assert.equal(page.slots.size, 0)
  assert.equal(page.services.get('firstMessageMotion'), undefined)
  page = undefined
})

test('the box leaves the card in the accepting commit and covers the message until it lands', () => {
  send()
  assert.equal(ghost().style.transform, 'translate(300px, 400px)')
  assert.equal(ghost().style.width, '700px')
  assert.equal(bubbleOpacity(), '0')
  frame()
  assert.equal(ghost().style.transform, 'translate(300px, 400px)', 'the first painted frame shows the source')
  frame()
  assert.notEqual(ghost().style.transform, 'translate(300px, 400px)')

  // The stored message replaces the echo with another element, and the chat has shifted meanwhile.
  page.render({ blank: false, bubble: { kind: 'node', rect: [860, 102, 180, 42] } })
  assert.equal(bubbleOpacity(), '0', 'the replacement stays covered')
  let last
  for (let step = 0; step < 60 && ghost(); step++) {
    last = ghost().style.transform
    assert.equal(bubbleOpacity(), '0')
    frame()
  }
  assert.equal(last, 'translate(860px, 102px)', 'the last frame of the box is exactly on the message')
  assert.ok(!ghost())
  assert.equal(bubbleOpacity(), '', 'the message is visible in the same frame')
  assert.equal(frames.length, 0)
  assert.equal($('.dsh-fmm-layer').childElementCount, 0)
})

test('the home stays at the text origin across an early switch to the chat', async () => {
  page = mount()
  page.render({ phase: 'sending' })
  page.render({ blank: false, phase: 'sending' })
  await Promise.resolve()
  const card = $('[data-composer-card]')
  const chrome = [...document.querySelectorAll('.dsh-fmm-chrome')]
  assert.equal(chrome.length, 2, 'headline and workspace row fade out')
  assert.equal(chrome[0].style.left, '300px')
  assert.equal(chrome[0].style.top, '330px')
  assert.equal(chrome[1].style.top, '376px')
  assert.equal(getComputedStyle(card).visibility, 'hidden', 'the pending draft never appears at the bottom')
  assert.equal(ghost().style.transform, 'translate(300px, 400px)')
  page.render({ blank: false, phase: 'sending', bubble: { kind: 'echo' } })
  frame()
  frame()
  assert.equal(ghost().style.transform, 'translate(300px, 400px)', 'wait for this local request')
  assert.equal(bubbleOpacity(), '0')
  page.render({ blank: false, inbox: transcript, bubble: { kind: 'echo' } })
  assert.equal(getComputedStyle(card).visibility, 'visible')
  assert.equal(ghost().style.transform, 'translate(300px, 400px)')
  frame()
  frame()
  assert.notEqual(ghost().style.transform, 'translate(300px, 400px)')
  assert.ok(Number(chrome[0].style.opacity) < 1)
  assert.equal(card.style.transform, '')
  for (let step = 0; step < 60 && ghost(); step++) frame()
  assert.equal($('.dsh-fmm-layer').childElementCount, 0)
  assert.equal(bubbleOpacity(), '')
})

test('rejection and cancellation release an early home handoff and ignore late echoes', async () => {
  for (const end of ['rejected', 'background', 'queued', 'unload']) {
    page = mount()
    page.render({ phase: 'sending' })
    page.render({ phase: 'sending', blank: false })
    await Promise.resolve()
    assert.ok(ghost(), end)
    if (end === 'rejected') page.render({ phase: 'plain' })
    if (end === 'queued') page.render({ blank: false, inbox: { ...emptyInbox, queue: [{ requestId: 'q' }] } })
    if (end === 'background') {
      hidden = true
      document.dispatchEvent(new window.Event('visibilitychange'))
      hidden = false
    }
    if (end === 'unload') page.unload()
    assert.equal($('.dsh-fmm-layer').childElementCount, 0, end)
    assert.equal($('.dsh-fmm-layer').style.clipPath, '', end)
    assert.equal($('[data-chat-flow]').style.opacity, '', end)
    assert.equal($('[data-chat-flow]').style.transform, '', end)
    assert.equal(getComputedStyle($('[data-composer-card]')).visibility, 'visible', end)
    if (end === 'rejected') assert.equal($('[data-composer-input]').textContent, 'Hello there')
    page.render({ blank: false, inbox: transcript, bubble: { kind: 'echo' } })
    assert.ok(!ghost(), end)
    assert.equal(bubbleOpacity(), '', end)
    assert.equal(frames.length, 0, end)
    page.unmount()
    page.unload()
    page = undefined
  }
})

test('the phone preview keeps its status strip while the full home card flies', () => {
  page = mount({ visibleDock: true })
  page.services.set('mobileComposerCollapse', { version: 1 })
  page.render({ phase: 'sending' })
  page.render({ blank: false, inbox: transcript })
  assert.equal(getComputedStyle($('[data-composer-card]')).visibility, 'visible')
  assert.equal($('[data-composer-seat] [data-composer-dock]').style.visibility, '', 'the retained status strip stays visible')
  assert.ok(!$('.dsh-fmm-chrome [data-composer-dock]'))
  assert.equal(ghost().style.transform, 'translate(300px, 400px)')
  page.render({ blank: false, bubble: { kind: 'echo' } })
  frame()
  assert.equal($('.dsh-fmm-surface').style.opacity, '1')
  assert.equal(ghost().style.getPropertyValue('--dsh-fmm-shadow-opacity'), '1')
  assert.equal($('[data-chat-flow]').style.opacity, '0')
  frame()
  assert.ok(Number($('.dsh-fmm-chrome').style.opacity) < 1)
  assert.notEqual(ghost().style.transform, 'translate(300px, 400px)')
  let last
  for (let step = 0; step < 60 && ghost(); step++) {
    last = ghost().style.transform
    assert.equal($('[data-composer-card]').style.transform, '')
    assert.equal($('[data-composer-card]').style.width, '')
    assert.equal($('[data-input-scroll]').style.height, '')
    assert.equal($('[data-composer-placeholder]').style.opacity, '')
    frame()
  }
  assert.equal(last, 'translate(860px, 90px)')
  assert.ok(!ghost())
  assert.equal(bubbleOpacity(), '')
  assert.equal($('[data-chat-flow]').style.opacity, '')
})

test('a home piece keeps the look it takes from the page without copying every computed style', () => {
  const theme = document.head.appendChild(document.createElement('style'))
  theme.textContent = `[data-content-phase="hero"] [data-hero-title] {
    font-family: Georgia; letter-spacing: -0.5px; max-width: 712px; cursor: help; }`
  try {
    send()
    const { style } = $('.dsh-fmm-chrome [data-hero-title]')
    assert.equal(style.fontFamily, 'Georgia')
    assert.equal(style.letterSpacing, '-0.5px')
    assert.equal(style.maxWidth, '712px')
    assert.equal(style.cursor, '', 'styles outside the short list are not copied')
  } finally {
    theme.remove()
  }
})

test('the box waits for a message that renders later, and gives up when none comes', () => {
  page = mount()
  page.render({ phase: 'sending' })
  page.render({ blank: false, inbox: transcript })
  for (let step = 0; step < 10; step++) frame()
  assert.equal(ghost().style.transform, 'translate(300px, 400px)')
  assert.equal(getComputedStyle($('[data-composer-card]')).visibility, 'visible')
  assert.equal($('[data-composer-card]').style.transform, '')
  assert.equal($('.dsh-fmm-surface').style.opacity, '1', 'the full surface waits at the home position')
  assert.equal(ghost().style.getPropertyValue('--dsh-fmm-shadow-opacity'), '1')
  assert.equal(document.querySelectorAll('.dsh-fmm-chrome').length, 2)
  page.render({ blank: false, bubble: { kind: 'node' } })
  frame()
  frame()
  assert.notEqual(ghost().style.transform, 'translate(300px, 400px)')

  page.unmount()
  page.unload()
  page = mount()
  page.render({ phase: 'sending' })
  page.render({ blank: false, inbox: transcript })
  for (let step = 0; step < 120; step++) frame()
  assert.ok(!ghost())
  assert.equal(frames.length, 0)
  assert.equal(document.querySelectorAll('.dsh-fmm-chrome').length, 0)
  assert.equal($('[data-composer-card]').style.transform, '', 'the composer returns to its docked place')
})

test('leaving the conversation, hiding the page, or unloading ends the flight at once', () => {
  const endings = {
    leave: () => { page.render({ blank: false, bubble: { kind: 'node' }, away: true }); frame() },
    hide: () => { hidden = true; document.dispatchEvent(new window.Event('visibilitychange')) },
    unload: () => { page.unload() },
  }
  for (const [name, end] of Object.entries(endings)) {
    hidden = false
    send()
    frame()
    frame()
    assert.ok(ghost(), name)
    end()
    assert.ok(!ghost(), name)
    assert.equal($('.dsh-fmm-layer').childElementCount, 0, name)
    assert.equal(frames.length, 0, name)
    page.unmount()
    page.unload()
    page = undefined
  }
})

test('sends that open no message, and other surfaces, stay untouched', () => {
  // A command or a failed send: the composer returns without a transcript echo.
  page = mount()
  page.render({ phase: 'sending' })
  page.render({ phase: 'plain' })
  assert.ok(!ghost())
  // Selecting another conversation also ends the home state, without anything being sent.
  page.render({ blank: false, inbox: transcript, bubble: { kind: 'echo' } })
  assert.ok(!ghost())
  page.unmount()
  page.unload()

  for (const options of [{ variant: 'embedded' }, { text: ' ' }, { reduced: true }]) {
    send(options)
    assert.ok(!ghost(), JSON.stringify(options))
    page.unmount()
    page.unload()
  }
  page = undefined
})

test('a refresh of an existing local inbox row does not start a flight', () => {
  page = mount()
  const inbox = { ...transcript, steering: [{ requestId: 'request-2' }], latestLocalChat: { requestId: 'request-2', steers: true } }
  page.render({ blank: false, phase: 'sending', inbox })
  page.render({ blank: false, inbox: structuredClone(inbox), bubble: { kind: 'echo' } })
  assert.ok(!ghost())
  // The newer steering echo retires, revealing the existing admitting row as the latest again.
  page.render({ blank: false, inbox: structuredClone(transcript), bubble: { kind: 'echo' } })
  assert.ok(!ghost())
})

test('a later message leaves the text area and covers only its own bubble', () => {
  for (const placement of ['admitting', 'steering']) {
    page = mount()
    const queue = [{ requestId: 'another' }]
    page.render({ blank: false, earlier: true, phase: 'sending', queuedEcho: true, inbox: { ...emptyInbox, queue } })
    page.render({
      blank: false, earlier: true, queuedEcho: true, bubble: { kind: 'echo' },
      inbox: { ...emptyInbox, queue, [placement]: [{ requestId: 'request-2' }],
        latestLocalChat: { requestId: 'request-2', steers: placement === 'steering' } },
    })
    assert.equal(ghost().style.transform, 'translate(300px, 628px)', placement)
    assert.equal(ghost().style.height, '36px')
    // The layer bottom clip starts at the text area's bottom (664), never below into the composer toolbar.
    assert.equal($('.dsh-fmm-layer').style.clipPath, 'inset(76px 0 -664px 0)')
    assert.equal(getComputedStyle($('li[data-submission-echo]')).opacity, '', 'queued dock row stays visible')
    const opacities = () => [...document.querySelectorAll('[data-message-bubble]')].map(item => getComputedStyle(item).opacity)
    assert.deepEqual(opacities(), ['', '0'], 'the earlier message stays visible')
    if (placement === 'steering') {
      // Steering can move from local echo to pending-steering before landing as a stored steering node.
      page.render({ blank: false, earlier: true, queuedEcho: true, bubble: { kind: 'pending-steering' } })
      assert.deepEqual(opacities(), ['', '0'], 'pending steering stays covered')
    }
    page.render({
      blank: false, earlier: true, queuedEcho: true, bubble: { kind: placement === 'steering' ? 'steering' : 'node' },
    })
    assert.deepEqual(opacities(), ['', '0'])
    for (let step = 0; step < 60 && ghost(); step++) frame()
    assert.ok(!ghost())
    assert.deepEqual(opacities(), ['', ''])
    page.unmount()
    page.unload()
  }
  page = undefined
})

test('a later message that is queued, off-screen below, or sent while another view covers the chat does not fly', () => {
  for (const scenario of [
    { name: 'queued', inbox: { ...emptyInbox, queue: [{ requestId: 'request-1' }] }, queuedEcho: true },
    { name: 'other-view-with-queue-echo', inbox: transcript, queuedEcho: true },
    { name: 'offscreen-below', inbox: transcript, bubble: { kind: 'echo', rect: [860, 820, 180, 42] } },
    { name: 'offscreen-above', inbox: transcript, bubble: { kind: 'echo', rect: [860, 10, 180, 42] } },
  ]) {
    page = mount()
    page.render({ blank: false, earlier: true, phase: 'sending', queuedEcho: scenario.queuedEcho })
    page.render({
      blank: false, earlier: true, queuedEcho: scenario.queuedEcho, inbox: scenario.inbox, bubble: scenario.bubble,
    })
    assert.ok(!ghost(), scenario.name)
    assert.equal(frames.length, 0, scenario.name)
    assert.equal($('.dsh-fmm-layer').childElementCount, 0, scenario.name)
    page.unmount()
    page.unload()
  }
  page = undefined
})

test('another home page can lift its own card, which waits for the conversation to open', () => {
  page = mount()
  const { version, fly } = page.services.get('firstMessageMotion')
  assert.equal(version, 1)
  const home = document.body.appendChild(document.createElement('div'))
  home.innerHTML = '<div data-rect="350,410,712,116"><textarea data-rect="350,418,700,52">From another home</textarea></div>'
  const [card] = home.children
  const cancel = fly({ card, field: card.firstChild, sessionId: SESSION })
  assert.equal(ghost().style.transform, 'translate(350px, 410px)')
  assert.equal($('.dsh-fmm-text').textContent, 'From another home')
  home.remove()
  for (let step = 0; step < 5; step++) frame()
  assert.equal(ghost().style.transform, 'translate(350px, 410px)', 'it holds while the conversation loads')
  page.render({ blank: false, bubble: { kind: 'node' } })
  for (let step = 0; step < 60 && ghost(); step++) frame()
  assert.ok(!ghost())
  assert.equal(bubbleOpacity(), '')
  assert.equal($('[data-composer-card]').style.transform, '', 'another home page keeps carrying its whole card')
  assert.equal(document.querySelectorAll('.dsh-fmm-chrome').length, 0)
  cancel()
})

test('leaving the conversation before its message loads ends the wait', () => {
  page = mount()
  page.render({ phase: 'sending' })
  page.render({ blank: false, inbox: transcript })
  frame()
  assert.ok(ghost())
  page.render({ blank: false, away: true })
  frame()
  assert.ok(!ghost())
  assert.equal(frames.length, 0)
})

test('a cancelled, empty, or invisible request leaves nothing behind', () => {
  page = mount()
  const { fly } = page.services.get('firstMessageMotion')
  const home = document.body.appendChild(document.createElement('div'))
  const request = (text, rect) => {
    home.innerHTML = `<div data-rect="${rect}"><textarea>${text}</textarea></div>`
    return { card: home.firstChild, field: home.querySelector('textarea'), sessionId: SESSION }
  }
  const cancel = fly(request('Hello', '350,410,712,116'))
  assert.ok(ghost())
  cancel()
  assert.ok(!ghost())
  assert.equal(frames.length, 0)
  for (const refused of [request(' ', '350,410,712,116'), request('Hello', '0,0,0,0')]) {
    const cancelRefused = fly(refused)
    assert.ok(!ghost())
    cancelRefused()
  }
  home.remove()
})

test('the text stays on its line although the bubble uses another line height', () => {
  const rules = document.head.appendChild(document.createElement('style'))
  rules.textContent = '[data-composer-input] { line-height: 24px } [data-message-bubble] { line-height: 22px }'
  try {
    send()
    const tops = () => [...document.querySelectorAll('.dsh-fmm-text')]
      .map(copy => Number(copy.style.transform.match(/, (.+)px\)/u)[1]))
    // The editor text starts 14px below the card's top edge; a 22px line has the same middle 1px lower.
    assert.deepEqual(tops(), [14, 15])
  } finally {
    rules.remove()
  }
})

test('the chat rows come in only as the home pieces go out', () => {
  send()
  const list = $('[data-chat-flow]')
  const chrome = $('.dsh-fmm-chrome')
  assert.equal(list.style.opacity, '0')
  while (ghost()) {
    assert.ok(Math.min(Number(list.style.opacity), Number(chrome.style.opacity)) < 0.2, 'the two never show together')
    frame()
  }
  assert.equal(list.style.opacity, '')
})

test('a fitted user bubble measures its opaque inner lines block clipped to the outer bubble box', () => {
  const rules = document.head.appendChild(document.createElement('style'))
  rules.textContent = [
    '[data-message-bubble] { background-color: rgba(0, 0, 0, 0); border-radius: 16px; }',
    '.lines { background-color: rgb(238, 242, 255); padding: 10px 16px; white-space: pre-line; line-height: 22px; }',
  ].join('\n')
  const ctx = createTestContext()
  plugin.apply(ctx)
  const Layer = ctx.slots.require('shell.overlay').component
  const Probe = ctx.slots.require('conversation.input.overlay').component
  const fittedBubble = createElement('div', { 'data-message-bubble': '', 'data-rect': '100,90,500,42' },
    createElement('div', { className: 'lines', 'data-rect': '220,90,500,42' }, 'Hello there'))
  const renderFitted = (blank: boolean, phase: string, inbox = emptyInbox, showBubble = false) => createElement('main', null,
    createElement(Layer),
    createElement('section', {
      'data-conversation-variant': 'main',
      'data-conversation-session': SESSION,
      'data-content-phase': blank ? 'hero' : 'active',
    }, createElement('div', { 'data-conversation-scroll': '', 'data-rect': '280,76,860,674' },
      createElement('div', { 'data-chat-flow': '' },
        showBubble && createElement('div', { 'data-submission-echo': '' }, fittedBubble)),
      createElement('div', { 'data-composer-seat': '' },
        createElement('div', { 'data-composer-card': '', 'data-rect': CARD.join() },
          createElement(Probe, {
            sessionId: SESSION,
            useSession: select => select({ blank, inbox }),
            useInput: select => select({ phase }),
          }),
          createElement('div', { 'data-input-scroll': '', 'data-rect': '300,628,680,36' },
            createElement('div', { 'data-composer-input': '', 'data-rect': '300,628,680,36' }, 'Hello there')))))))
  const roots = bundle.createRootManager()
  try {
    const mounted = roots.mount(renderFitted(true, 'plain'))
    mounted.rerender(renderFitted(true, 'sending'))
    mounted.rerender(renderFitted(false, 'plain', transcript, true))
    assert.ok(ghost())
    const clonedText = [...document.querySelectorAll('.dsh-fmm-text')].at(-1) as HTMLElement
    assert.equal(clonedText.style.whiteSpace, 'pre-wrap')
    let settledBox = ghost()
    for (let i = 0; i < 60 && ghost(); i++) {
      settledBox = ghost()
      frame()
    }
    const surface = $('.dsh-fmm-surface') as HTMLElement | null
    assert.ok(settledBox, 'flight ran at least one frame')
    assert.equal(settledBox.style.transform, 'translate(220px, 90px)')
    assert.equal(settledBox.style.width, '380px')
    assert.ok(surface === null || /rgb\(238, 242, 255\)/u.test(surface.style.backgroundColor))
  } finally {
    roots.unmountAll()
    ctx.disposeSync()
    rules.remove()
  }
})

/** Send under a conversation whose last row stands at 560 and that DSH scrolls up by 124 to add the message. */
function sendBelowHistory(props = {}) {
  page = mount()
  const chat = { blank: false, ...props }
  page.render({ ...chat, history: 560, phase: 'sending' })
  page.render({ ...chat, history: 436, inbox: transcript, bubble: { kind: 'echo', rect: [860, 484, 180, 42] } })
  const row = $('[data-chat-flow-kind="turn-tail"]')
  return {
    list: $('[data-chat-flow]'),
    rowTop: () => rectOf(row).top,
    boxTop: () => Number(ghost().style.transform.match(/, (.+)px\)/u)[1]),
    scroll: (by, kind = 'node') => page.render({
      ...chat, history: 436 - by, bubble: { kind, rect: [860, 484 - by, 180, 42] },
    }),
  }
}

test('the history slides up with the message instead of jumping ahead of it', () => {
  const { list, rowTop, boxTop } = sendBelowHistory()
  assert.equal(rowTop(), 560, 'the history has not moved in the frame that adds the message')
  assert.equal(boxTop(), 628)
  const left = []
  while (ghost()) {
    left.push([(rowTop() - 436) / 124, (boxTop() - 484) / 144])
    frame()
  }
  for (const [history, message] of left) {
    assert.ok(Math.abs(history - message) < 0.01, `both have the same part of the way left, got ${history} and ${message}`)
  }
  assert.equal(rowTop(), 436)
  assert.equal(list.style.transform, '')
})

test('a reply that arrives mid-flight moves neither the message nor the history at once', () => {
  const { rowTop, boxTop, scroll } = sendBelowHistory()
  for (let step = 0; step < 21; step++) frame()
  const before = [rowTop(), boxTop()]
  const observed = [rowTop(), boxTop()]
  // The reply grows a row, and DSH scrolls from its resize observer, after this frame's own callbacks.
  scroll(49)
  resize()
  assert.ok(Math.abs(rowTop() - before[0]) <= 1, 'the history is where the last frame had it')
  assert.ok(Math.abs(boxTop() - before[1]) <= 1, 'so is the message')
  let steps = 0
  for (; ghost(); steps++) {
    assert.ok(Math.abs(rowTop() - observed[0]) < 14 && Math.abs(boxTop() - observed[1]) < 14, 'no frame jumps')
    observed.splice(0, 2, rowTop(), boxTop())
    frame()
    assert.ok(steps < 40)
  }
  assert.equal(observed[1], 435, 'the message still lands on its final place')
  assert.equal(rowTop(), 387)
})

test('a list that DSH or the reader is scrolling is not moved a second time', () => {
  const native = sendBelowHistory({ nativeMotion: true })
  assert.equal(native.rowTop(), 436)
  assert.equal(native.list.style.transform, '')
  assert.equal(native.boxTop(), 628, 'the message still leaves from the composer')
  page.unmount()
  page.unload()

  const { rowTop, scroll } = sendBelowHistory()
  for (let step = 0; step < 10; step++) frame()
  const before = rowTop()
  document.dispatchEvent(new window.Event('wheel'))
  scroll(-60)
  resize()
  assert.equal(rowTop(), before + 60, 'the list follows the reader')
})

test('the history leaves from where it was painted, not from where a cleared draft put it in between', () => {
  page = mount()
  page.render({ blank: false, history: 300, phase: 'sending' })
  frame()
  page.render({ blank: false, history: 272, phase: 'sending' })
  resize()
  // The editor may publish its cleared draft before the inbox subscription updates.
  page.render({ blank: false, history: 478 })
  page.render({ blank: false, history: 354, inbox: transcript, bubble: { kind: 'echo', rect: [860, 402, 180, 42] } })
  assert.equal(rectOf($('[data-chat-flow-kind="turn-tail"]')).top, 272)
})

test('a failed send stops watching the chat', () => {
  page = mount()
  page.render({ blank: false, history: 560, phase: 'sending' })
  page.render({ blank: false, history: 560 })
  let steps = 0
  for (; frames.length > 0; steps++) {
    frame()
    assert.ok(steps < 400)
  }
  assert.equal(observers.size, 0)
})

test('a history that was out of sight does not rush through the view', () => {
  page = mount()
  page.render({ blank: false, history: 2400, phase: 'sending' })
  page.render({ blank: false, history: 436, inbox: transcript, bubble: { kind: 'echo', rect: [860, 484, 180, 42] } })
  assert.ok(ghost())
  assert.equal($('[data-chat-flow]').style.transform, '')
})

test('sends suppress composer height transitions from capture through landing and restore them afterwards', () => {
  const prop = '--dsh-composer-transition-properties'
  page = mount()
  const card = () => $('[data-composer-card]')
  // Home send holds transition suppression from capture through landing and clears afterwards.
  page.render({ blank: true, phase: 'sending' })
  assert.equal(card().style.getPropertyValue(prop), 'none')
  page.render({ blank: false, inbox: transcript, bubble: { kind: 'echo', rect: BUBBLE } })
  assert.ok(ghost())
  assert.equal(card().style.getPropertyValue(prop), 'none')
  while (ghost()) {
    assert.equal(card().style.getPropertyValue(prop), 'none')
    frame()
  }
  assert.equal(card().style.getPropertyValue(prop), '')
  page.unmount()
  page.unload()

  // Docked send holds transition suppression until the flight completes.
  page = mount()
  page.render({ blank: false, history: 560, phase: 'sending' })
  assert.equal(card().style.getPropertyValue(prop), 'none')
  page.render({ blank: false, history: 436, inbox: transcript, bubble: { kind: 'echo', rect: [860, 484, 180, 42] } })
  assert.ok(ghost())
  assert.equal(card().style.getPropertyValue(prop), 'none')
  while (ghost()) {
    assert.equal(card().style.getPropertyValue(prop), 'none')
    frame()
  }
  assert.equal(card().style.getPropertyValue(prop), '')

  // A docked send that queues instead of flying clears the hold immediately.
  page.render({ blank: false, history: 560, phase: 'sending' })
  assert.equal(card().style.getPropertyValue(prop), 'none')
  page.render({ blank: false, history: 560, inbox: { ...emptyInbox, queue: [{ requestId: 'request-2' }] } })
  assert.equal(card().style.getPropertyValue(prop), '')
})
