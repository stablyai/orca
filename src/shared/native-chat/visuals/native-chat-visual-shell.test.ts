import { describe, expect, it } from 'vitest'
import { createNativeChatVisualShownPages } from './native-chat-visual-shown-pages'
import {
  extractNativeChatVisualStaticLinks,
  findNativeChatVisualImageRefs
} from './native-chat-visual-images'
import {
  NATIVE_CHAT_VISUAL_CDN_ORIGINS,
  NATIVE_CHAT_VISUAL_CSP,
  NATIVE_CHAT_VISUAL_ZOOM_TYPE,
  buildNativeChatVisualDocument,
  nativeChatVisualIsolatedCsp,
  readNativeChatVisualFrameMessage
} from './native-chat-visual-shell'

const THEME = { colorScheme: 'dark' as const, tokens: {} }
const LABELS = {
  not_found: 'Image not found',
  not_an_image: 'Not an image file',
  too_large: 'Image too large',
  unavailable: 'Image unavailable'
}
const TINY_PNG_BASE64 = 'iVBORw0KGgo='

function extractCsp(documentHtml: string): string {
  const match = documentHtml.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/)
  if (!match) {
    throw new Error('CSP meta tag missing')
  }
  return match[1]
}

function assertIsolatedDocument(documentHtml: string): string {
  const csp = extractCsp(documentHtml)
  expect(csp).not.toMatch(/https?:/i)
  for (const origin of NATIVE_CHAT_VISUAL_CDN_ORIGINS) {
    expect(csp).not.toContain(origin)
  }
  const nonceMatch = csp.match(/script-src 'nonce-([0-9a-f]{32})'/)
  expect(nonceMatch).not.toBeNull()
  const nonce = nonceMatch![1]
  expect(csp).toBe(nativeChatVisualIsolatedCsp(nonce))
  expect(documentHtml).toContain(`<script nonce="${nonce}">`)
  return nonce
}

describe('native chat visual CSP isolation (STA-23203)', () => {
  it('fails closed with a fresh per-document script nonce when allowExternalOrigins is omitted or false', () => {
    const visualHtml =
      '<meta http-equiv="Content-Security-Policy" content="default-src *"><script>alert(1)</script><img src="data:image/png;base64,AA==">'
    const omitted = buildNativeChatVisualDocument({
      html: visualHtml,
      channel: 'chan',
      theme: THEME
    })
    const denied = buildNativeChatVisualDocument({
      html: visualHtml,
      channel: 'chan',
      theme: THEME,
      allowExternalOrigins: false
    })
    const allowed = buildNativeChatVisualDocument({
      html: visualHtml,
      channel: 'chan',
      theme: THEME,
      allowExternalOrigins: true
    })

    const nonce1 = assertIsolatedDocument(omitted)
    const nonce2 = assertIsolatedDocument(denied)
    expect(nonce1).not.toBe(nonce2)
    // Author <script> tag receives no nonce and cannot execute; CSP precedes visual markup.
    expect(omitted.indexOf(`script-src 'nonce-${nonce1}'`)).toBeLessThan(
      omitted.indexOf(visualHtml)
    )
    expect(extractCsp(allowed)).toBe(NATIVE_CHAT_VISUAL_CSP)
  })

  it('isolates pages with inlined local host images or host-status placeholders while keeping CDN access for image-free pages', async () => {
    const shown = createNativeChatVisualShownPages<{ html: string; revision: string }>(
      1024 * 1024,
      () => LABELS
    )

    const withLocalImage = await shown.join('local', undefined, () =>
      shown.inline(
        'local',
        'chat-1',
        {
          html: '<img src="/Users/alice/secret.png"><script src="https://cdn.jsdelivr.net/npm/chart.js"></script>',
          revision: 'rev-local'
        },
        async () => ({
          ok: true,
          revision: 'img-rev-1',
          mimeType: 'image/png',
          sizeBytes: 8,
          offset: 0,
          base64: TINY_PNG_BASE64
        })
      )
    )
    if (withLocalImage === 'abandoned') {
      throw new Error('unexpected abandonment')
    }
    expect(withLocalImage.hasLocalImages).toBe(true)
    expect(withLocalImage.html).toContain(`data:image/png;base64,${TINY_PNG_BASE64}`)
    expect(shown.peek('local')?.hasLocalImages).toBe(true)

    const localDoc = buildNativeChatVisualDocument({
      html: withLocalImage.html,
      channel: 'c1',
      theme: THEME,
      allowExternalOrigins: !withLocalImage.hasLocalImages
    })
    assertIsolatedDocument(localDoc)

    const withMissingLocalImage = await shown.join('missing', undefined, () =>
      shown.inline(
        'missing',
        'chat-1',
        { html: '<img src="/Users/alice/probe.png">', revision: 'rev-missing' },
        async () => ({ ok: false, error: 'not_found' })
      )
    )
    if (withMissingLocalImage === 'abandoned') {
      throw new Error('unexpected abandonment')
    }
    expect(withMissingLocalImage.hasLocalImages).toBe(true)

    const cdnOnly = await shown.join('cdn', undefined, () =>
      shown.inline(
        'cdn',
        'chat-1',
        {
          html: '<a href="diagram.png">Download</a><link rel="icon" href="icon.png"><script src="https://cdn.jsdelivr.net/npm/mermaid/dist/mermaid.min.js"></script><img src="https://cdn.jsdelivr.net/gh/example/logo.png">',
          revision: 'rev-cdn'
        },
        async () => {
          throw new Error('non-image hrefs and CDN URLs must not trigger host image reads')
        }
      )
    )
    if (cdnOnly === 'abandoned') {
      throw new Error('unexpected abandonment')
    }
    expect(cdnOnly.hasLocalImages).toBe(false)
    expect(shown.peek('cdn')?.hasLocalImages).toBe(false)

    const cdnDoc = buildNativeChatVisualDocument({
      html: cdnOnly.html,
      channel: 'c2',
      theme: THEME,
      allowExternalOrigins: !cdnOnly.hasLocalImages
    })
    expect(extractCsp(cdnDoc)).toBe(NATIVE_CHAT_VISUAL_CSP)
  })

  it('ignores anchor/link hrefs as image refs while keeping SVG image hrefs, and decodes static http(s) anchor links', () => {
    const html = [
      '<a href="diagram.png">local link</a>',
      '<link rel="icon" href="favicon.png">',
      '<svg><image href="chart.png" /><feImage xlink:href="bg.png" /></svg>',
      '<a href="https://docs.example.com/a?x=1&amp;y=2&#x26;z=3&#38;w=4">docs</a>',
      '<a href="javascript:alert(1)">bad</a>',
      '<script>var fake = "<a href=\\"https://evil.example.com\\">x</a>"</script>'
    ].join('')

    expect(findNativeChatVisualImageRefs(html).map((ref) => ref.src)).toEqual([
      'chart.png',
      'bg.png'
    ])
    expect([...extractNativeChatVisualStaticLinks(html)]).toEqual([
      'https://docs.example.com/a?x=1&y=2&z=3&w=4'
    ])
  })

  it('retries a transient unreachable image read and flags only retryable image failures', async () => {
    const shown = createNativeChatVisualShownPages<{ html: string; revision: string }>(
      1024 * 1024,
      () => LABELS
    )
    const okPng = {
      ok: true as const,
      revision: 'r',
      mimeType: 'image/png',
      sizeBytes: 8,
      offset: 0,
      base64: TINY_PNG_BASE64
    }
    let calls = 0
    const run = async (key: string, html: string, call: Parameters<typeof shown.inline>[3]) => {
      const page = await shown.join(key, undefined, () =>
        shown.inline(key, 'chat-1', { html, revision: key }, call)
      )
      if (page === 'abandoned') {
        throw new Error('abandoned')
      }
      return page
    }
    const [recovered, partial, unsupported, denied] = await Promise.all([
      run('blip', '<img src="p03-render3.jpg">', async () =>
        ++calls === 1 ? 'unreachable' : okPng
      ),
      run('partial', '<img src="a.png"><img src="b.png">', async ({ src }) =>
        src === 'a.png' ? okPng : 'unreachable'
      ),
      run('old-host', '<img src="a.png">', async () => 'unsupported'),
      run('denied', '<img src="a.png">', async () => ({ ok: false, error: 'denied' }))
    ])
    expect([calls, recovered.hasRetryableImageFailure]).toEqual([2, false])
    expect(recovered.html).toContain(`data:image/png;base64,${TINY_PNG_BASE64}`)
    expect([
      partial.hasRetryableImageFailure,
      unsupported.hasRetryableImageFailure,
      denied.hasRetryableImageFailure
    ]).toEqual([true, false, false])
  })
})

describe('native chat visual zoom message', () => {
  it('accepts only finite Ctrl+wheel deltas at a finite page point on its own channel', () => {
    const zoom = {
      channel: 'c1',
      type: NATIVE_CHAT_VISUAL_ZOOM_TYPE,
      deltaY: -30,
      deltaMode: 0,
      x: 12,
      y: 40
    }
    expect(readNativeChatVisualFrameMessage(zoom, 'c1')).toEqual({
      kind: 'zoom',
      deltaY: -30,
      deltaMode: 0,
      x: 12,
      y: 40
    })
    expect(readNativeChatVisualFrameMessage(zoom, 'other')).toBeNull()
    expect(readNativeChatVisualFrameMessage({ ...zoom, deltaY: 0 }, 'c1')).toBeNull()
    expect(readNativeChatVisualFrameMessage({ ...zoom, deltaY: Infinity }, 'c1')).toBeNull()
    expect(readNativeChatVisualFrameMessage({ ...zoom, deltaMode: 3 }, 'c1')).toBeNull()
    expect(readNativeChatVisualFrameMessage({ ...zoom, x: '12' }, 'c1')).toBeNull()
    expect(readNativeChatVisualFrameMessage({ ...zoom, y: Number.NaN }, 'c1')).toBeNull()
  })
})
