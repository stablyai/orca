// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { BROWSER_ANNOTATION_VIEWPORT_MESSAGE_PREFIX } from './browser-annotation-viewport-bridge-contract'
import { buildBrowserAnnotationViewportBridgeScript } from './browser-annotation-viewport-bridge'
import { parseBrowserAnnotationViewportReport } from './browser-annotation-viewport-report'

const frames: FrameRequestCallback[] = []
const reports: string[] = []
globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
  frames.push(cb)
  return frames.length
}) as typeof requestAnimationFrame
globalThis.cancelAnimationFrame = (() => {}) as typeof cancelAnimationFrame

const TOKEN = 'test-token-0123456789'

function flush(): void {
  while (frames.length > 0) {
    frames.shift()!(0)
  }
}

function runBridge(): void {
  const script = buildBrowserAnnotationViewportBridgeScript({
    emitViewport: true,
    enabled: true,
    markers: [],
    selectionId: 'pick-1',
    token: TOKEN
  })
  reports.length = 0
  vi.spyOn(console, 'debug').mockImplementation((...args: unknown[]) => {
    const message = String(args[0] ?? '')
    const marker = BROWSER_ANNOTATION_VIEWPORT_MESSAGE_PREFIX + TOKEN + ':'
    if (message.startsWith(marker)) {
      reports.push(message.slice(marker.length))
    }
  })
  new Function(script)()
  flush()
}

function lastReport(): Record<string, unknown> {
  return JSON.parse(reports.at(-1)!) as Record<string, unknown>
}

afterEach(() => {
  new Function(
    buildBrowserAnnotationViewportBridgeScript({
      emitViewport: false,
      enabled: false,
      markers: [],
      token: TOKEN
    })
  )()
  vi.restoreAllMocks()
  reports.length = 0
})

it('flags a window scroll report once, then clears the flag on the next frame', () => {
  runBridge()
  expect(lastReport().scrolled).toBe(false)
  window.dispatchEvent(new Event('scroll'))
  flush()
  expect(lastReport().scrolled).toBe(true)
  window.dispatchEvent(new Event('resize'))
  flush()
  expect(lastReport().scrolled).toBe(false)
})

it('flags an inner container scroll that leaves window scroll fixed, and the parser keeps it', () => {
  runBridge()
  const inner = document.createElement('div')
  document.body.append(inner)
  inner.dispatchEvent(new Event('scroll'))
  flush()
  expect(lastReport().scrolled).toBe(true)
  expect(lastReport().scrollY).toBe(0)
  expect(parseBrowserAnnotationViewportReport(JSON.stringify(lastReport()))?.scrolled).toBe(true)
})
