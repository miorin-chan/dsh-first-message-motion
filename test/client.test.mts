import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { afterEach, beforeEach, test } from 'node:test'
import { JSDOM } from 'jsdom'

const require = createRequire(import.meta.url)
const SESSION = 'session-1'
const CARD = [300, 400, 700, 120]
const DOCKED = [300, 620, 700, 100]
const BUBBLE = [860, 90, 180, 42]

const dom = new JSDOM('<!doctype html><body></body>', { pretendToBeVisual: false })
const { window } = dom
for (const name of ['window', 'document', 'HTMLElement', 'Node', 'getComputedStyle']) globalThis[name] = window[name]
globalThis.IS_REACT_ACT_ENVIRONMENT = true
globalThis.CSS = { escape: value => value }

// jsdom has no layout: elements report the rectangle in `data-rect`.
const rectOf = element => {
  const [left, top, width, height] = (element.dataset?.rect ?? '0,0,0,0').split(',').map(Number)
  return { left, top, width, height }
}
window.Element.prototype.getBoundingClientRect = function () { return rectOf(this) }
window.Element.prototype.animate = () => ({})
Object.defineProperty(window.HTMLElement.prototype, 'innerText', { get() { return this.textContent } })
let hidden = false
Object.defineProperty(window.document, 'hidden', { get: () => hidden })

let frames = []
globalThis.requestAnimationFrame = callback => { frames.push(callback); return callback }
globalThis.cancelAnimationFrame = callback => { frames = frames.filter(item => item !== callback) }
let now = 0
function frame(ms = 16) {
  now += ms
  const due = frames
  frames = []
  for (const callback of due) callback(now)
}

let plugin
window.__ModuleLoader__ = {
  load(entry) {
    assert.equal(entry.id, '@miorin/dsh-first-message-motion')
    plugin = entry.factory(require)
  },
}
await import('../client.js')
const { act, createElement } = await import('react')
const { createRoot } = await import('react-dom/client')

const $ = selector => document.querySelector(selector)
const ghost = () => $('.dsh-fmm-box')
const bubbleOpacity = () => getComputedStyle($('[data-message-bubble]')).opacity

/** One host page: the shell overlay, the home composer, and the state DSH drives them with. */
function mount({ variant = 'main', text = 'Hello there', reduced = false } = {}) {
  globalThis.matchMedia = () => ({ matches: reduced })
  const slots = new Map()
  const effects = []
  const services = new Map()
  plugin.apply({
    effect(install) { const dispose = install(); effects.push(dispose); return dispose },
    provide(name, value) { services.set(name, value); return () => { services.delete(name) } },
    slots: {
      inject: (_name, install) => install(),
      register(options, component) {
        slots.set(options.name, component)
        return () => { slots.delete(options.name) }
      },
    },
  })
  const Layer = slots.get('shell.overlay')
  const Probe = slots.get('conversation.input.overlay')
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
    blank = true, phase = 'plain', submissions = [], bubble, earlier = false, away = false, queuedEcho = false,
  }) {
    const session = { blank, pendingSubmissions: submissions }
    return createElement('main', null,
      createElement(Layer),
      createElement('section', {
        'data-conversation-variant': variant,
        'data-conversation-session': away ? 'session-2' : SESSION,
        'data-content-phase': blank ? 'hero' : 'active',
      }, createElement('div', { 'data-conversation-scroll': '', 'data-rect': '280,76,860,674' },
        earlier && message('node', [900, 20, 140, 42], 'earlier'),
        bubble && message(bubble.kind, bubble.rect ?? BUBBLE),
        createElement('div', { 'data-composer-seat': '', 'data-rect': blank ? '280,275,860,240' : '280,620,860,130' },
          blank && createElement('div', { key: 'hero-title', 'data-hero-title': '', 'data-rect': '300,330,700,40' }, 'Headline'),
          blank && createElement('div', { key: 'hero-workspace', 'data-hero-workspace': '', 'data-rect': '300,376,700,24' }, 'Workspace'),
          queuedEcho && createElement('ul', null, createElement('li', { 'data-submission-echo': '' }, 'Queued')),
          createElement('div', { 'data-composer-card': '', 'data-rect': (blank ? CARD : DOCKED).join() },
            createElement('div', { 'data-input-scroll': '', 'data-rect': blank ? '300,408,696,56' : '300,628,696,36' },
              createElement('div', { 'data-composer-input': '', 'data-rect': '316,414,668,24' }, blank || phase === 'sending' ? text : ''),
              createElement('div', { 'data-composer-placeholder': '', 'data-rect': '316,414,668,24' }, 'Placeholder')),
            createElement(Probe, {
              sessionId: SESSION, useSession: select => select(session), useInput: select => select({ phase }),
            }))))))
  }
  const container = document.body.appendChild(document.createElement('div'))
  const root = createRoot(container)
  const render = props => act(() => { root.render(createElement(Page, props)) })
  render({})
  return {
    slots, services, render, unload: () => { for (const dispose of effects.splice(0).reverse()) dispose() },
    unmount: () => { act(() => { root.unmount() }); container.remove() },
  }
}

const transcript = [{ placement: 'transcript' }]
let page
beforeEach(() => { hidden = false; frames = [] })
afterEach(() => { page?.unmount(); page?.unload(); page = undefined })

function send(options) {
  page = mount(options)
  page.render({ phase: 'sending' })
  assert.equal(ghost(), null, 'sending alone changes nothing on screen')
  page.render({ blank: false, submissions: transcript, bubble: { kind: 'echo' } })
}

test('registers one probe and one layer, and releases both', () => {
  page = mount()
  assert.deepEqual([...page.slots.keys()].sort(), ['conversation.input.overlay', 'shell.overlay'])
  page.unmount()
  page.unload()
  assert.equal(page.slots.size, 0)
  assert.equal(page.services.size, 0)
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
  const [left, top] = last.match(/[\d.]+/gu).map(Number)
  assert.ok(Math.abs(left - 860) < 2 && Math.abs(top - 102) < 2, `the box meets the message, got ${last}`)
  assert.equal(ghost(), null)
  assert.equal(bubbleOpacity(), '', 'the message is visible in the same frame')
  assert.equal(frames.length, 0)
  assert.equal($('.dsh-fmm-layer').childElementCount, 0)
})

test('the home composer frame slides into the docked composer while its home pieces fade', () => {
  send()
  const card = $('[data-composer-card]')
  const scroll = $('[data-input-scroll]')
  const placeholder = $('[data-composer-placeholder]')
  const chrome = [...document.querySelectorAll('.dsh-fmm-chrome')]
  assert.equal(chrome.length, 2, 'headline and workspace row fade out')
  assert.equal(chrome[0].style.left, '300px')
  assert.equal(chrome[0].style.top, '330px')
  assert.equal(chrome[1].style.top, '376px')
  assert.equal(card.style.transform, 'translate(0px, -220px)', 'the frame starts where it was sent from')
  assert.equal(scroll.style.height, '56px', 'the text area keeps its home height at the start')
  assert.equal(placeholder.style.opacity, '0', 'the home text is not doubled by the new placeholder')
  assert.equal($('.dsh-fmm-seat-hide'), null, 'the real docked frame is visible from the first frame')
  assert.equal($('.dsh-fmm-surface').style.opacity, '0', 'only the text rises during the flight')
  assert.equal(chrome[0].style.opacity, '1')
  frame()
  frame()
  assert.notEqual(card.style.transform, 'translate(0px, -220px)')
  assert.notEqual(scroll.style.height, '56px')
  assert.ok(Number(chrome[0].style.opacity) < 1, 'the home pieces fade during the move')
  for (let step = 0; step < 60 && ghost(); step++) frame()
  assert.equal(ghost(), null)
  assert.equal(card.style.transform, '', 'the real docked frame stays in place after landing')
  assert.equal(scroll.style.height, '')
  assert.equal(placeholder.style.opacity, '')
  assert.equal(document.querySelectorAll('.dsh-fmm-chrome').length, 0)
  assert.equal(bubbleOpacity(), '')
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

test('hiding the page mid-move restores the docked composer at once', () => {
  send()
  const card = $('[data-composer-card]')
  const scroll = $('[data-input-scroll]')
  const placeholder = $('[data-composer-placeholder]')
  frame()
  frame()
  assert.notEqual(card.style.transform, '')
  hidden = true
  document.dispatchEvent(new window.Event('visibilitychange'))
  assert.equal(ghost(), null)
  assert.equal(card.style.transform, '')
  assert.equal(scroll.style.height, '')
  assert.equal(placeholder.style.opacity, '')
  assert.equal(document.querySelectorAll('.dsh-fmm-chrome').length, 0)
  assert.equal($('.dsh-fmm-seat-hide'), null)
})

test('the box waits for a message that renders later, and gives up when none comes', () => {
  page = mount()
  page.render({ phase: 'sending' })
  page.render({ blank: false, submissions: transcript })
  for (let step = 0; step < 10; step++) frame()
  assert.equal(ghost().style.transform, 'translate(300px, 400px)')
  assert.ok($('.dsh-fmm-seat-hide'), 'the docked frame waits out of sight until the move can start')
  assert.equal($('[data-composer-card]').style.transform, '')
  assert.equal($('.dsh-fmm-surface').style.opacity, '1', 'the waiting frame still looks like the home card')
  assert.equal(document.querySelectorAll('.dsh-fmm-chrome').length, 2)
  page.render({ blank: false, bubble: { kind: 'node' } })
  frame()
  frame()
  assert.notEqual(ghost().style.transform, 'translate(300px, 400px)')
  assert.equal($('.dsh-fmm-seat-hide'), null)

  page.unmount()
  page.unload()
  page = mount()
  page.render({ phase: 'sending' })
  page.render({ blank: false, submissions: transcript })
  for (let step = 0; step < 120; step++) frame()
  assert.equal(ghost(), null)
  assert.equal(frames.length, 0)
  assert.equal($('.dsh-fmm-seat-hide'), null)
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
    assert.equal(ghost(), null, name)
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
  assert.equal(ghost(), null)
  // Selecting another conversation also ends the home state, without anything being sent.
  page.render({ blank: false, bubble: { kind: 'node' } })
  assert.equal(ghost(), null)
  page.unmount()
  page.unload()

  for (const options of [{ variant: 'embedded' }, { text: ' ' }, { reduced: true }]) {
    send(options)
    assert.equal(ghost(), null, JSON.stringify(options))
    page.unmount()
    page.unload()
  }
  page = undefined
})

test('a later message leaves the text area and covers only its own bubble', () => {
  for (const placement of ['transcript', 'steering']) {
    page = mount()
    page.render({ blank: false, earlier: true, phase: 'sending', queuedEcho: true })
    page.render({
      blank: false, earlier: true, queuedEcho: true, submissions: [{ placement }], bubble: { kind: 'echo' },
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
    assert.equal(ghost(), null)
    assert.deepEqual(opacities(), ['', ''])
    page.unmount()
    page.unload()
  }
  page = undefined
})

test('a later message that is queued, off-screen below, or sent while another view covers the chat does not fly', () => {
  for (const scenario of [
    { name: 'queued', submissions: [{ placement: 'queued' }], queuedEcho: true },
    { name: 'other-view-with-queue-echo', submissions: [{ placement: 'transcript' }], queuedEcho: true },
    { name: 'offscreen-below', submissions: [{ placement: 'transcript' }], bubble: { kind: 'echo', rect: [860, 820, 180, 42] } },
    { name: 'offscreen-above', submissions: [{ placement: 'transcript' }], bubble: { kind: 'echo', rect: [860, 10, 180, 42] } },
  ]) {
    page = mount()
    page.render({ blank: false, earlier: true, phase: 'sending', queuedEcho: scenario.queuedEcho })
    page.render({
      blank: false, earlier: true, queuedEcho: scenario.queuedEcho, submissions: scenario.submissions, bubble: scenario.bubble,
    })
    assert.equal(ghost(), null, scenario.name)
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
  assert.equal(ghost(), null)
  assert.equal(bubbleOpacity(), '')
  assert.equal($('[data-composer-card]').style.transform, '', 'another home page keeps carrying its whole card')
  assert.equal(document.querySelectorAll('.dsh-fmm-chrome').length, 0)
  cancel()
})

test('leaving the conversation before its message loads ends the wait', () => {
  page = mount()
  page.render({ phase: 'sending' })
  page.render({ blank: false, submissions: transcript })
  frame()
  assert.ok(ghost())
  page.render({ blank: false, away: true })
  frame()
  assert.equal(ghost(), null)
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
  assert.equal(ghost(), null)
  assert.equal(frames.length, 0)
  for (const refused of [request(' ', '350,410,712,116'), request('Hello', '0,0,0,0')]) {
    const cancelRefused = fly(refused)
    assert.equal(ghost(), null)
    cancelRefused()
  }
  home.remove()
})
