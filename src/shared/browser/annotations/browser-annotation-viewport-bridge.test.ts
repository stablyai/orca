// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import type { BrowserGrabPayload, BrowserPageAnnotation } from '../element-grab/browser-grab-types'
import {
  BROWSER_GRAB_SELECTED_ATTRIBUTE,
  buildBrowserAnnotationViewportBridgeScript,
  isValidBrowserAnnotationViewportBridgeMarkers,
  type BrowserAnnotationViewportBridgeMarker,
  type BrowserAnnotationViewportBridgeOptions,
  type BrowserSetAnnotationViewportBridgeArgs
} from './browser-annotation-viewport-bridge'

const selectionId = '2026-12-15T12:00:00.000Z'
const rect = { x: 40, y: 300, width: 100, height: 32 }
const marker = { id: 'note', index: 0, rectPage: rect, rectViewport: rect, isFixed: false }
const saved = { ...marker, targetId: selectionId }
const token = 'test-viewport-bridge'
const overlay = '[data-orca-browser-annotation-overlay]'

function inject(options: Partial<BrowserAnnotationViewportBridgeOptions>): void {
  const script = buildBrowserAnnotationViewportBridgeScript({
    enabled: true,
    emitViewport: false,
    markers: [],
    token,
    ...options
  })
  new Function(script)()
}

function captureOverlay() {
  const attach = vi.spyOn(Element.prototype, 'attachShadow')
  return (selector = '.marker') => {
    const root = attach.mock.results.at(-1)
    const badge = root?.type === 'return' && root.value.querySelector<HTMLElement>(selector)
    if (!badge) {
      throw new Error('Missing annotation badge')
    }
    return badge
  }
}

function paint(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()))
}

afterEach(() => {
  window.dispatchEvent(new Event('beforeunload'))
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

it('follows a saved pick through iframe scroll, clipping and tab switches (#70323)', async () => {
  vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(800)
  vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(600)
  const frame = document.createElement('iframe')
  frame.style.cssText = 'position:absolute;inset:0;width:800px;height:600px;border:0px;padding:0px'
  frame.srcdoc =
    '<body style="margin:0"><div style="height:300px"></div><button>annotate me</button><div style="height:3000px"></div></body>'
  document.body.append(frame)
  await vi.waitFor(() => expect(frame.contentDocument?.querySelector('button')).toBeTruthy())
  const child = frame.contentWindow
  const button = frame.contentDocument?.querySelector('button')
  if (!button || !child) {
    throw new Error('Missing same-origin iframe')
  }
  // happy-dom does not link frameElement or lay out the frame.
  Object.defineProperties(child, {
    frameElement: { configurable: true, value: frame },
    innerWidth: { configurable: true, value: 800 },
    innerHeight: { configurable: true, value: 600 }
  })
  vi.spyOn(frame, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 800, 600))
  let top = 300
  vi.spyOn(button, 'getBoundingClientRect').mockImplementation(() => new DOMRect(40, top, 100, 32))
  const scrollTo = async (y: number) => {
    top = y
    child.dispatchEvent(new Event('scroll'))
    await paint()
    expect(window.scrollY).toBe(0)
  }
  const getBadge = captureOverlay()
  button.setAttribute(BROWSER_GRAB_SELECTED_ATTRIBUTE, selectionId)
  inject({ emitViewport: true, selectionId })
  // Saving can remove the shared pick attribute before the first animation frame.
  button.removeAttribute(BROWSER_GRAB_SELECTED_ATTRIBUTE)
  inject({ markers: [saved] })
  await paint()
  const badge = getBadge()
  expect(badge.style.transform).toBe('translate3d(78px,320px,0)')

  await scrollTo(150)
  expect.soft(badge.style.transform).toBe('translate3d(78px,170px,0)')
  await scrollTo(-50)
  expect.soft(badge.style.display).toBe('none')
  await scrollTo(220)
  expect(badge.style.display).toBe('flex')
  expect.soft(badge.style.transform).toBe('translate3d(78px,240px,0)')

  inject({ enabled: false })
  expect(document.querySelector(overlay)).toBeNull()
  await scrollTo(200)
  inject({ markers: [saved] })
  await paint()
  await scrollTo(100)
  expect(getBadge().style.transform).toBe('translate3d(78px,120px,0)')
  window.dispatchEvent(new Event('beforeunload'))
  expect(document.querySelector(overlay)).toBeNull()
  expect(Reflect.has(globalThis, '__orcaBrowserAnnotationTargets')).toBe(false)
})

it('falls back to page or fixed coordinates when a captured target disappears', async () => {
  const getBadge = captureOverlay()
  const target = document.createElement('button')
  target.setAttribute(BROWSER_GRAB_SELECTED_ATTRIBUTE, selectionId)
  document.body.append(target)
  vi.spyOn(target, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 30, 100, 32))
  const fixed = {
    ...marker,
    id: 'fixed',
    targetId: 'unresolved',
    isFixed: true,
    rectViewport: { ...rect, y: 50 }
  }
  inject({ markers: [fixed] })
  inject({ emitViewport: true, selectionId })
  target.removeAttribute(BROWSER_GRAB_SELECTED_ATTRIBUTE)
  inject({ markers: [saved, fixed, { ...marker, id: 'legacy' }] })
  await paint()
  expect.soft(getBadge().style.transform).toBe('translate3d(48px,50px,0)')
  target.remove()
  vi.spyOn(window, 'scrollX', 'get').mockReturnValue(10)
  vi.spyOn(window, 'scrollY', 'get').mockReturnValue(100)
  window.dispatchEvent(new Event('scroll'))
  await paint()
  expect(getBadge().style.transform).toBe('translate3d(68px,220px,0)')
  expect(getBadge('.marker:nth-of-type(2)').style.transform).toBe('translate3d(78px,70px,0)')
  expect(getBadge('.marker:last-child').style.transform).toBe('translate3d(68px,220px,0)')
})

it('accepts legacy markers and only nonempty target IDs of at most 140 characters', () => {
  expect(isValidBrowserAnnotationViewportBridgeMarkers([marker, saved])).toBe(true)
  expect(
    isValidBrowserAnnotationViewportBridgeMarkers([{ ...marker, targetId: 'x'.repeat(140) }])
  ).toBe(true)
  for (const targetId of ['', 'x'.repeat(141), 1, null]) {
    expect(isValidBrowserAnnotationViewportBridgeMarkers([{ ...marker, targetId }])).toBe(false)
  }
})

it('sends each annotation and selection with its own capture identity', async () => {
  // Renderer modules are outside the shared tests' Node TypeScript project.
  const { syntheticGrabPayload } = await vi.importActual<{
    syntheticGrabPayload(): BrowserGrabPayload
  }>(
    '../../../renderer/src/components/browser-pane/annotate/testing/synthetic-grab-payload.fixture'
  )
  const payload = { ...syntheticGrabPayload(), screenshot: null }
  payload.page.capturedAt = selectionId
  const annotation: BrowserPageAnnotation = {
    id: 'note',
    browserPageId: 'guest',
    comment: 'Move this',
    createdAt: selectionId,
    intent: 'change',
    priority: 'suggestion',
    payload
  }
  const selected = syntheticGrabPayload()
  selected.page.capturedAt = '2026-12-15T12:00:01.000Z'
  const markers: BrowserAnnotationViewportBridgeMarker[] = []
  const args = {
    toolTargetId: 'guest',
    annotations: [annotation],
    pendingPayload: null,
    selectedPayloads: [selected],
    surfaceActive: true,
    token,
    transport: {
      async setAnnotationViewportBridge(request: BrowserSetAnnotationViewportBridgeArgs) {
        markers.push(...request.markers)
        return true
      }
    }
  }
  const { syncGuestAnnotationViewportBridge } = await vi.importActual<{
    syncGuestAnnotationViewportBridge(input: typeof args): void
  }>(
    '../../../renderer/src/components/browser-pane/annotate/viewport/guest-annotation-viewport-bridge'
  )
  syncGuestAnnotationViewportBridge(args)
  expect(markers).toMatchObject([
    { kind: 'selection', targetId: '2026-12-15T12:00:01.000Z' },
    { kind: 'annotation', targetId: selectionId }
  ])
})
