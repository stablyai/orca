import { describe, expect, it } from 'vitest'
import type {
  BrowserAnnotationPayload,
  BrowserPageAnnotation
} from '../element-grab/browser-grab-types'
import { formatBrowserAnnotationsAsMarkdown } from './browser-annotation-output'
import { isValidBrowserAnnotationViewportBridgeMarkers } from './browser-annotation-viewport-bridge'
import { formatGrabPayloadsForClipboard } from './browser-element-clipboard'
import { browserPageAnnotationSchema } from './browser-page-annotation-schema'

function makePayload(
  tagName: string,
  selector: string,
  textSnippet: string,
  url = 'https://example.com/pricing'
): BrowserAnnotationPayload {
  return {
    page: {
      sanitizedUrl: url,
      title: 'Pricing',
      viewportWidth: 1280,
      viewportHeight: 720,
      scrollX: 0,
      scrollY: 0,
      devicePixelRatio: 2,
      capturedAt: '2026-12-02T00:00:00.000Z'
    },
    target: {
      tagName,
      selector,
      sourceFile: 'src/Pricing.tsx:42',
      reactComponents: 'PricingCard > Action',
      textSnippet,
      htmlSnippet: `<${tagName}>${textSnippet}</${tagName}>`,
      attributes: {},
      accessibility: {
        role: tagName === 'button' ? 'button' : null,
        accessibleName: textSnippet,
        ariaLabel: null,
        ariaLabelledBy: null
      },
      rectViewport: { x: 20, y: 40, width: 160, height: 40 },
      rectPage: { x: 20, y: 40, width: 160, height: 40 },
      computedStyles: {
        display: 'flex',
        position: 'relative',
        width: '160px',
        height: '40px',
        margin: '0px',
        padding: '8px',
        color: 'rgb(255, 255, 255)',
        backgroundColor: 'rgb(37, 99, 235)',
        border: '0px none',
        borderRadius: '6px',
        fontFamily: 'Geist',
        fontSize: '14px',
        fontWeight: '500',
        lineHeight: '20px',
        textAlign: 'center',
        zIndex: 'auto'
      }
    },
    nearbyText: [],
    ancestorPath: ['main', 'section'],
    screenshot: null
  }
}

describe('multi-element browser annotations and clipboard format', () => {
  it('formats numbered peer elements for clipboard copy/cut and chat paste', () => {
    const first = makePayload('button', 'button.primary', 'Start trial')
    const second = makePayload('h1', 'section.hero > h1', 'Simple pricing')
    const formatted = formatGrabPayloadsForClipboard([first, second])

    expect(formatted).toContain(
      'Attached browser context (2 elements) from https://example.com/pricing'
    )
    expect(formatted).toContain('[1] <button> "Start trial"')
    expect(formatted).toContain('- Selector: button.primary')
    expect(formatted).toContain('[2] <h1> "Simple pricing"')
    expect(formatted).toContain('- Selector: section.hero > h1')
  })

  it('redacts metadata on additionalPayloads and renders multi-target markdown with equal fidelity', () => {
    const primary = makePayload(
      'button',
      'button.primary',
      'Start trial',
      'https://kagi.com/search?token=secret-one&q=a'
    )
    const peer = makePayload(
      'button',
      'button.secondary',
      'Compare plans',
      'https://kagi.com/search?token=secret-two&q=b'
    )
    const raw: BrowserPageAnnotation = {
      id: 'ann-1',
      browserPageId: 'page-1',
      comment: 'Swap the order of [1] and [2]',
      intent: 'change',
      priority: 'important',
      createdAt: '2026-12-02T00:00:00.000Z',
      payload: primary,
      additionalPayloads: [peer]
    }

    const parsed = browserPageAnnotationSchema.parse(raw)
    expect(parsed.payload.page.sanitizedUrl).toBe('https://kagi.com/search?q=a')
    expect(parsed.additionalPayloads?.[0]?.page.sanitizedUrl).toBe('https://kagi.com/search?q=b')

    const markdown = formatBrowserAnnotationsAsMarkdown([parsed], { includeDiagnostics: true })
    expect(markdown).toContain('### 1. 2 selected elements')
    expect(markdown).toContain('**[1]**')
    expect(markdown).toContain('`button.primary`')
    expect(markdown).toContain('**[2]**')
    expect(markdown).toContain('`button.secondary`')
    expect(markdown).toContain('**Feedback:** Swap the order of [1] and [2]')
  })

  it('does not strand a surrogate pair when an element label is clipped', () => {
    const payload = makePayload('div', 'div.card', `${'a'.repeat(59)}😀tail`)
    payload.target.accessibility.accessibleName = ''
    const annotation: BrowserPageAnnotation = {
      id: 'ann-emoji',
      browserPageId: 'page-1',
      comment: 'Adjust spacing',
      intent: 'change',
      priority: 'important',
      createdAt: '2026-12-02T00:00:00.000Z',
      payload
    }

    const markdown = formatBrowserAnnotationsAsMarkdown([annotation])
    expect(markdown).toContain(`### 1. PricingCard > Action div "${'a'.repeat(59)}"`)

    const clipped = makePayload('div', 'div.card', `${'a'.repeat(56)}😀tail`)
    const formatted = formatGrabPayloadsForClipboard([clipped, clipped])
    expect(formatted).toContain(`[1] <div> "${'a'.repeat(56)}..."`)
  })

  it('validates selection and multi-target viewport bridge markers', () => {
    const rect = { x: 10, y: 20, width: 100, height: 30 }
    expect(
      isValidBrowserAnnotationViewportBridgeMarkers([
        {
          id: 'sel-1',
          index: 0,
          label: '1',
          kind: 'selection',
          isFixed: false,
          rectPage: rect,
          rectViewport: rect
        },
        {
          id: 'ann-1:0',
          index: 0,
          label: '1.1',
          kind: 'annotation',
          isFixed: false,
          rectPage: rect,
          rectViewport: rect
        }
      ])
    ).toBe(true)

    expect(
      isValidBrowserAnnotationViewportBridgeMarkers([
        { id: 'bad', index: 0, kind: 'unknown', isFixed: false, rectPage: rect, rectViewport: rect }
      ])
    ).toBe(false)
  })
})
