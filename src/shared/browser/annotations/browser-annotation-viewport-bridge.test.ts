// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  BROWSER_GRAB_SELECTED_ATTRIBUTE,
  buildBrowserAnnotationViewportBridgeScript,
  type BrowserAnnotationViewportBridgeOptions
} from './browser-annotation-viewport-bridge'

function getBridgeMarkerElement(id: string): HTMLElement | undefined {
  const bridge: unknown = Reflect.get(globalThis, '__orcaBrowserAnnotationViewportBridge')
  if (typeof bridge !== 'object' || bridge === null) {
    return undefined
  }
  const elements: unknown = Reflect.get(bridge, 'markerElements')
  if (!(elements instanceof Map)) {
    return undefined
  }
  const element: unknown = elements.get(id)
  return element instanceof HTMLElement ? element : undefined
}

function getMarkerTargetsMap(): Map<string, Element | null> | undefined {
  const targets: unknown = Reflect.get(globalThis, '__orcaBrowserAnnotationTargets')
  return targets instanceof Map ? targets : undefined
}

const TOKEN = 'test_bridge_token_123456'

function runBridge(options: Partial<BrowserAnnotationViewportBridgeOptions>): void {
  const code = buildBrowserAnnotationViewportBridgeScript({
    enabled: true,
    emitViewport: false,
    markers: [],
    token: TOKEN,
    ...options
  })
  new Function(code)()
}

function setRect(element: Element, rect: { x: number; y: number; width: number; height: number }) {
  vi.spyOn(element, 'getBoundingClientRect').mockImplementation(
    () => new DOMRect(rect.x, rect.y, rect.width, rect.height)
  )
}

describe('browser annotation viewport bridge', () => {
  let rafQueue: FrameRequestCallback[] = []

  const flushRaf = () => {
    const callbacks = rafQueue
    rafQueue = []
    callbacks.forEach((callback) => callback(0))
  }

  beforeEach(() => {
    rafQueue = []
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      rafQueue.push(callback)
      return rafQueue.length
    })
    vi.stubGlobal('cancelAnimationFrame', vi.fn())
    Object.defineProperty(window, 'innerWidth', { value: 1200, configurable: true })
    Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true })
    Object.defineProperty(window, 'scrollX', { value: 0, configurable: true })
    Object.defineProperty(window, 'scrollY', { value: 0, configurable: true })
  })

  afterEach(() => {
    runBridge({ enabled: false, markers: [] })
    document.body.innerHTML = ''
    Reflect.deleteProperty(globalThis, '__orcaBrowserAnnotationTargets')
    Reflect.deleteProperty(globalThis, '__orcaBrowserAnnotationDetachedTargets')
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('hides a tracked badge when a virtualized inner-scroll element unmounts instead of pinning it at stale rectPage', () => {
    const scroller = document.createElement('div')
    scroller.style.overflowY = 'auto'
    setRect(scroller, { x: 0, y: 0, width: 1000, height: 600 })

    const paragraph = document.createElement('p')
    paragraph.setAttribute(BROWSER_GRAB_SELECTED_ATTRIBUTE, 'cap-1')
    const paragraphRect = { x: 40, y: 120, width: 300, height: 30 }
    vi.spyOn(paragraph, 'getBoundingClientRect').mockImplementation(
      () => new DOMRect(paragraphRect.x, paragraphRect.y, paragraphRect.width, paragraphRect.height)
    )
    scroller.appendChild(paragraph)
    document.body.appendChild(scroller)

    // 1. Capture the live DOM element while the pending pick is selected.
    runBridge({ emitViewport: true, selectionId: 'cap-1', markers: [] })
    flushRaf()

    // 2. Save the annotation and remove the selection tag, as the grab overlay does.
    paragraph.removeAttribute(BROWSER_GRAB_SELECTED_ATTRIBUTE)
    const marker = {
      id: 'note-1',
      index: 0,
      kind: 'annotation' as const,
      isFixed: false,
      rectPage: { x: 40, y: 120, width: 300, height: 30 },
      rectViewport: { x: 40, y: 120, width: 300, height: 30 },
      targetId: 'cap-1'
    }
    runBridge({ emitViewport: false, markers: [marker] })
    flushRaf()

    const badge = getBridgeMarkerElement('note-1')
    expect(badge?.style.display).toBe('flex')
    expect(badge?.style.transform).toBe('translate3d(178px,138px,0)')

    // 3. Scroll inside the inner container (window.scrollY stays 0); badge follows the live element.
    paragraphRect.y = 60
    scroller.dispatchEvent(new Event('scroll'))
    flushRaf()
    expect(badge?.style.display).toBe('flex')
    expect(badge?.style.transform).toBe('translate3d(178px,78px,0)')

    // 4. Virtual list unmounts the paragraph while window.scrollY is still 0; badge must hide
    //    instead of snapping back to stale rectPage (178px, 138px).
    paragraph.remove()
    scroller.dispatchEvent(new Event('scroll'))
    flushRaf()
    expect(badge?.style.display).toBe('none')
    expect(getMarkerTargetsMap()?.has('cap-1')).toBe(false)

    // 5. Subsequent scrolls keep the detached badge hidden.
    scroller.dispatchEvent(new Event('scroll'))
    flushRaf()
    expect(badge?.style.display).toBe('none')
  })

  it('keeps rectPage fallback when a marker was never bound to a live DOM element', () => {
    const marker = {
      id: 'note-fallback',
      index: 0,
      kind: 'annotation' as const,
      isFixed: false,
      rectPage: { x: 40, y: 200, width: 100, height: 24 },
      rectViewport: { x: 40, y: 200, width: 100, height: 24 }
    }
    Object.defineProperty(window, 'scrollY', { value: 50, configurable: true })

    runBridge({ markers: [marker] })
    flushRaf()

    const badge = getBridgeMarkerElement('note-fallback')
    expect(badge?.style.display).toBe('flex')
    expect(badge?.style.transform).toBe('translate3d(78px,162px,0)')
  })
})
