// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  BROWSER_GRAB_SELECTED_ATTRIBUTE,
  buildBrowserAnnotationViewportBridgeScript,
  type BrowserAnnotationViewportBridgeMarker
} from './browser-annotation-viewport-bridge'

const frames: FrameRequestCallback[] = []
const shadowRoots: ShadowRoot[] = []

function flushFrames(): void {
  frames.splice(0).forEach((callback) => callback(0))
}

function runBridge({
  markers = [],
  selectionId,
  enabled = true
}: {
  markers?: BrowserAnnotationViewportBridgeMarker[]
  selectionId?: string
  enabled?: boolean
}): void {
  const script = buildBrowserAnnotationViewportBridgeScript({
    emitViewport: selectionId !== undefined,
    enabled,
    markers,
    ...(selectionId ? { selectionId } : {}),
    token: 'test-token-0123456789'
  })
  new Function(script)()
  flushFrames()
}

function badgeStyle(): CSSStyleDeclaration {
  const badge = shadowRoots.at(-1)?.querySelector('.marker')
  if (!(badge instanceof HTMLElement)) {
    throw new Error('badge not rendered')
  }
  return badge.style
}

function savedMarker(): BrowserAnnotationViewportBridgeMarker {
  const rectPage = { x: 10, y: 300, width: 100, height: 20 }
  return {
    id: 'note-1',
    index: 0,
    kind: 'annotation',
    isFixed: false,
    rectPage,
    rectViewport: rectPage,
    targetId: 'picked'
  }
}

// The grab overlay tags the pick only while it is pending; the saved note no longer has the tag.
function trackSavedBadge(button: HTMLElement): void {
  button.setAttribute(BROWSER_GRAB_SELECTED_ATTRIBUTE, 'picked')
  runBridge({ selectionId: 'picked' })
  button.removeAttribute(BROWSER_GRAB_SELECTED_ATTRIBUTE)
  runBridge({ markers: [savedMarker()] })
}

beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback))
  vi.stubGlobal('cancelAnimationFrame', () => {})
  vi.spyOn(console, 'debug').mockImplementation(() => {})
  const attachShadow = Element.prototype.attachShadow
  vi.spyOn(Element.prototype, 'attachShadow').mockImplementation(function (
    this: Element,
    init: ShadowRootInit
  ) {
    const root = attachShadow.call(this, init)
    shadowRoots.push(root)
    return root
  })
})

afterEach(() => {
  runBridge({ enabled: false })
  frames.length = 0
  shadowRoots.length = 0
  document.body.replaceChildren()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('keeps a saved badge on its element when a same-origin iframe scrolls, and hides it once clipped', async () => {
  const iframe = document.createElement('iframe')
  iframe.style.cssText = 'width:300px;height:200px;border:0;padding:0'
  iframe.srcdoc = '<button>Inner</button>'
  document.body.append(iframe)
  await new Promise((resolve) => iframe.addEventListener('load', resolve, { once: true }))
  const child = iframe.contentWindow
  const button = child?.document.querySelector('button')
  if (!child || !button) {
    throw new Error('iframe did not load')
  }
  // happy-dom leaves frameElement unset; Chromium links the child window to its iframe.
  Object.defineProperties(child, {
    frameElement: { value: iframe },
    innerWidth: { value: 300 },
    innerHeight: { value: 200 }
  })
  vi.spyOn(iframe, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 100, 300, 200))
  let top = 50
  vi.spyOn(button, 'getBoundingClientRect').mockImplementation(() => new DOMRect(10, top, 100, 20))
  const scrollChild = (scrollY: number): void => {
    top = 50 - scrollY
    child.document.dispatchEvent(new Event('scroll'))
    flushFrames()
  }

  trackSavedBadge(button)
  expect(badgeStyle().transform).toBe('translate3d(48px,158px,0)')

  scrollChild(30)
  expect(badgeStyle().transform).toBe('translate3d(48px,128px,0)')

  scrollChild(100)
  expect(badgeStyle().display).toBe('none')
})

it('falls back to the captured position once the page removes the element', () => {
  const button = document.createElement('button')
  document.body.append(button)
  vi.spyOn(button, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 100, 100, 20))
  trackSavedBadge(button)
  expect(badgeStyle().transform).toBe('translate3d(48px,108px,0)')

  button.remove()
  window.dispatchEvent(new Event('scroll'))
  flushFrames()
  expect(badgeStyle().transform).toBe('translate3d(48px,308px,0)')
})

it('clips a saved badge to an overflow container and hides it once the element leaves', () => {
  const scroller = document.createElement('div')
  scroller.style.overflowY = 'auto'
  const button = document.createElement('button')
  scroller.append(button)
  document.body.append(scroller)
  vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 250, 300, 200))
  let top = 300
  vi.spyOn(button, 'getBoundingClientRect').mockImplementation(() => new DOMRect(10, top, 100, 20))
  const scrollTo = (nextTop: number): void => {
    top = nextTop
    scroller.dispatchEvent(new Event('scroll'))
    flushFrames()
  }
  trackSavedBadge(button)
  expect(badgeStyle().transform).toBe('translate3d(48px,308px,0)')

  scrollTo(440)
  expect(badgeStyle().transform).toBe('translate3d(48px,438px,0)')

  scrollTo(200)
  expect(badgeStyle().display).toBe('none')
})

it('shares one scroll listener and one ResizeObserver across every tracked element', () => {
  const observed = new Set<Element>()
  let observers = 0
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor() {
        observers += 1
      }
      observe(target: Element): void {
        observed.add(target)
      }
      unobserve(target: Element): void {
        observed.delete(target)
      }
      disconnect(): void {}
    }
  )
  const addListener = vi.spyOn(window, 'addEventListener')
  const removeListener = vi.spyOn(window, 'removeEventListener')
  const picks = Array.from({ length: 6 }, (_, index) => {
    const button = document.createElement('button')
    button.setAttribute(BROWSER_GRAB_SELECTED_ATTRIBUTE, `pick-${index}`)
    document.body.append(button)
    return button
  })
  const selectionMarkers = (count: number): BrowserAnnotationViewportBridgeMarker[] =>
    picks.slice(0, count).map((_, index) => ({
      ...savedMarker(),
      id: `selection-${index}`,
      index,
      kind: 'selection',
      targetId: `pick-${index}`
    }))
  const scrollListeners = (): number =>
    addListener.mock.calls.filter(([type]) => type === 'scroll').length

  runBridge({ markers: selectionMarkers(3) })
  const afterThree = scrollListeners()
  runBridge({ markers: selectionMarkers(6) })

  expect(scrollListeners()).toBe(afterThree)
  expect(observers).toBe(1)
  expect(observed).toEqual(new Set([...picks, document.documentElement]))

  runBridge({ markers: [] })
  expect(observed.size).toBe(0)
  expect(removeListener.mock.calls.filter(([type]) => type === 'scroll')).toHaveLength(1)
})

it.each(['the element', 'an ancestor'])(
  'does not clip a saved badge to overflow outside the top layer when %s is in it',
  (inTopLayer) => {
    const clipper = document.createElement('div')
    clipper.style.overflowY = 'hidden'
    const dialog = document.createElement('dialog')
    const button = document.createElement('button')
    dialog.append(button)
    clipper.append(dialog)
    document.body.append(clipper)
    const topLayer = inTopLayer === 'the element' ? button : dialog
    const matches = Element.prototype.matches
    vi.spyOn(Element.prototype, 'matches').mockImplementation(function (
      this: Element,
      selector: string
    ) {
      return this === topLayer || matches.call(this, selector)
    })
    vi.spyOn(clipper, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 300, 100))
    vi.spyOn(button, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 300, 100, 20))

    trackSavedBadge(button)

    expect(badgeStyle().display).not.toBe('none')
    expect(badgeStyle().transform).toBe('translate3d(48px,308px,0)')
  }
)

it('does not clip a saved badge to a display: contents ancestor, which has no box', () => {
  const wrapper = document.createElement('div')
  wrapper.style.cssText = 'display:contents;overflow-y:hidden'
  const button = document.createElement('button')
  wrapper.append(button)
  document.body.append(wrapper)
  vi.spyOn(wrapper, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 0, 0))
  vi.spyOn(button, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 300, 100, 20))

  trackSavedBadge(button)

  expect(badgeStyle().display).not.toBe('none')
  expect(badgeStyle().transform).toBe('translate3d(48px,308px,0)')
})
