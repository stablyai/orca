import { describe, expect, it } from 'vitest'
import { createNativeChatVisualShownPages } from './native-chat-visual-shown-pages'
import {
  NATIVE_CHAT_VISUAL_DRAFT_PROMPT_TYPE,
  NATIVE_CHAT_VISUAL_MAX_PROMPT_LENGTH
} from './native-chat-visual-frame-messages'
import {
  NATIVE_CHAT_VISUAL_CDN_ORIGINS,
  NATIVE_CHAT_VISUAL_CSP,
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
})

describe('native chat visual draft-prompt frame messages', () => {
  it('accepts a bounded prompt on the matching channel and normalizes line endings', () => {
    expect(
      readNativeChatVisualFrameMessage(
        {
          channel: 'chan-1',
          type: NATIVE_CHAT_VISUAL_DRAFT_PROMPT_TYPE,
          prompt: '  Deploy staging\r\nRun smoke tests\r  '
        },
        'chan-1'
      )
    ).toEqual({
      kind: 'draft-prompt',
      prompt: 'Deploy staging\nRun smoke tests'
    })
  })

  it('rejects wrong channels, non-strings, blank prompts, and oversized payloads', () => {
    expect(
      readNativeChatVisualFrameMessage(
        { channel: 'other', type: NATIVE_CHAT_VISUAL_DRAFT_PROMPT_TYPE, prompt: 'Run tests' },
        'chan-1'
      )
    ).toBeNull()
    expect(
      readNativeChatVisualFrameMessage(
        { channel: 'chan-1', type: NATIVE_CHAT_VISUAL_DRAFT_PROMPT_TYPE, prompt: 123 },
        'chan-1'
      )
    ).toBeNull()
    expect(
      readNativeChatVisualFrameMessage(
        { channel: 'chan-1', type: NATIVE_CHAT_VISUAL_DRAFT_PROMPT_TYPE, prompt: '  \r\n\t ' },
        'chan-1'
      )
    ).toBeNull()
    expect(
      readNativeChatVisualFrameMessage(
        {
          channel: 'chan-1',
          type: NATIVE_CHAT_VISUAL_DRAFT_PROMPT_TYPE,
          prompt: 'a'.repeat(NATIVE_CHAT_VISUAL_MAX_PROMPT_LENGTH + 1)
        },
        'chan-1'
      )
    ).toBeNull()
    expect(
      readNativeChatVisualFrameMessage(
        {
          channel: 'chan-1',
          type: NATIVE_CHAT_VISUAL_DRAFT_PROMPT_TYPE,
          prompt: `${' '.repeat(NATIVE_CHAT_VISUAL_MAX_PROMPT_LENGTH * 2)}ok`
        },
        'chan-1'
      )
    ).toBeNull()
  })

  it('embeds the trusted data-orca-prompt click bridge before visual markup', () => {
    const visualHtml = '<button data-orca-prompt="Deploy">Deploy</button>'
    const doc = buildNativeChatVisualDocument({
      html: visualHtml,
      channel: 'chan-1',
      theme: THEME,
      allowExternalOrigins: true
    })
    const bridgeIdx = doc.indexOf('orca-visual-draft-prompt')
    expect(bridgeIdx).toBeGreaterThan(-1)
    expect(bridgeIdx).toBeLessThan(doc.indexOf(visualHtml))
    const scriptMatch = doc.match(/<script(?: nonce="[^"]+")?>([\s\S]*?)<\/script>/)
    expect(scriptMatch).not.toBeNull()
    expect(() => new Function(scriptMatch![1])).not.toThrow()
  })
})
