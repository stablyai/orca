// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  isNativeChatVisualOpenImageEnvelope,
  NATIVE_CHAT_VISUAL_OPEN_IMAGE_TYPE,
  readNativeChatVisualOpenImageMessage
} from './native-chat-visual-open-image'
import {
  buildNativeChatVisualDocument,
  readNativeChatVisualFrameMessage
} from './native-chat-visual-shell'

const THEME = { colorScheme: 'dark' as const, tokens: {} }
const CHANNEL = 'visual-chan-1'

// Minimal valid 1x1 binary image headers for every supported format.
const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
const TINY_PNG_DATA_URI = `data:image/png;base64,${TINY_PNG_BASE64}`
const TINY_JPEG_DATA_URI = 'data:image/jpeg;base64,/9j/wAALCAABAAEBAREA/9k='
const TINY_JPG_DATA_URI = 'data:image/jpg;base64,/9j/wAALCAABAAEBAREA/9k='
const TINY_GIF_DATA_URI =
  'data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw=='
const TINY_WEBP_DATA_URI = 'data:image/webp;base64,UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAAAAAAAAAAAAAAA=='
const TINY_BMP_DATA_URI =
  'data:image/bmp;base64,Qk06AAAAAAAAADYAAAAoAAAAAQAAAAEAAAABABgAAAAAAAQAAAAAAAAAAAAAAAAAAAAAAAAA////AA=='
const TINY_AVIF_DATA_URI =
  'data:image/avif;base64,AAAAFGZ0eXBhdmlmAAAAAGF2aWYAAAAwbWV0YQAAAAAAAAAkaXBycAAAABxpcGNvAAAAFGlzcGUAAAAAAAAAAQAAAAE='
const SVG_UTF8_DATA_URI =
  'data:image/svg+xml;charset=utf-8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%2210%22%20height%3D%2210%22%2F%3E'

// Oversized or unreadable headers (rejected pre-decode, fail-closed).
const OVERSIZED_PNG_DATA_URI = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAnEAAAJxACAIAAAA='
const OVERSIZED_AVIF_DATA_URI =
  'data:image/avif;base64,AAAAFGZ0eXBhdmlmAAAAAGF2aWYAAAAwbWV0YQAAAAAAAAAkaXBycAAAABxpcGNvAAAAFGlzcGUAAAAAAACcQAAAnEA='
const OVERSIZED_AVIF_GRID_DATA_URI =
  'data:image/avif;base64,AAAAFGZ0eXBhdmlmAAAAAGF2aWYAAABEbWV0YQAAAAAAAAA4aXBycAAAADBpcGNvAAAAFGlzcGUAAAAAAAABAAAAAQAAAAAUaXNwZQAAAAAAAB9AAAAXcA=='
const MISSING_ISPE_AVIF_DATA_URI = 'data:image/avif;base64,AAAAFGZ0eXBhdmlmAAAAAGF2aWY='

function extractBootstrapScript(documentHtml: string): string {
  const match = documentHtml.match(/<script(?:\s+nonce="[0-9a-f]+")?>([\s\S]*?)<\/script>/)
  if (!match) {
    throw new Error('Bootstrap script missing from visual document')
  }
  return match[1]
}

function mountShellBootstrap(
  bodyHtml: string,
  allowExternalOrigins = false
): {
  messages: unknown[]
  cleanup: () => void
} {
  document.documentElement.innerHTML = `<head></head><body>${bodyHtml}</body>`
  const messages: unknown[] = []
  const postMessageSpy = vi.spyOn(window, 'postMessage').mockImplementation((message: unknown) => {
    messages.push(message)
  })
  const listeners: {
    target: EventTarget
    type: string
    listener: EventListenerOrEventListenerObject
    options?: boolean | AddEventListenerOptions
  }[] = []
  const origDocAdd = document.addEventListener.bind(document)
  const origWinAdd = window.addEventListener.bind(window)
  const docSpy = vi
    .spyOn(document, 'addEventListener')
    .mockImplementation((type, listener, options) => {
      listeners.push({ target: document, type, listener, options })
      return origDocAdd(type, listener, options)
    })
  const winSpy = vi
    .spyOn(window, 'addEventListener')
    .mockImplementation((type, listener, options) => {
      listeners.push({ target: window, type, listener, options })
      return origWinAdd(type, listener, options)
    })

  const doc = buildNativeChatVisualDocument({
    html: `<body>${bodyHtml}</body>`,
    channel: CHANNEL,
    theme: THEME,
    allowExternalOrigins
  })
  new Function(extractBootstrapScript(doc))()
  docSpy.mockRestore()
  winSpy.mockRestore()
  messages.length = 0

  return {
    messages,
    cleanup: () => {
      for (const entry of listeners) {
        entry.target.removeEventListener(entry.type, entry.listener, entry.options)
      }
      postMessageSpy.mockRestore()
      document.body.innerHTML = ''
    }
  }
}

function dispatchClick(
  target: Element,
  init: MouseEventInit & { trusted?: boolean } = {}
): MouseEvent {
  const { trusted = true, ...mouseInit } = init
  const event = new MouseEvent('click', {
    bubbles: true,
    cancelable: true,
    button: 0,
    ...mouseInit
  })
  Object.defineProperty(event, 'isTrusted', { value: trusted })
  target.dispatchEvent(event)
  return event
}

describe('native chat visual open-image protocol', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('identifies open-image envelopes in O(1) without inspecting src', () => {
    expect(
      isNativeChatVisualOpenImageEnvelope(
        { channel: CHANNEL, type: NATIVE_CHAT_VISUAL_OPEN_IMAGE_TYPE },
        CHANNEL
      )
    ).toBe(true)
    expect(
      isNativeChatVisualOpenImageEnvelope(
        { channel: 'other', type: NATIVE_CHAT_VISUAL_OPEN_IMAGE_TYPE },
        CHANNEL
      )
    ).toBe(false)
    expect(
      isNativeChatVisualOpenImageEnvelope({ channel: CHANNEL, type: 'orca-visual-size' }, CHANNEL)
    ).toBe(false)
  })

  it('accepts supported data:image formats with valid bounds, normalizes base64, and clamps alt without splitting emoji', () => {
    const validSources = [
      [`DATA:IMAGE/PNG;BASE64, ${TINY_PNG_BASE64}\n`, TINY_PNG_DATA_URI],
      [TINY_JPEG_DATA_URI, TINY_JPEG_DATA_URI],
      [TINY_JPG_DATA_URI, TINY_JPG_DATA_URI],
      [TINY_GIF_DATA_URI, TINY_GIF_DATA_URI],
      [TINY_WEBP_DATA_URI, TINY_WEBP_DATA_URI],
      [TINY_AVIF_DATA_URI, TINY_AVIF_DATA_URI],
      [TINY_BMP_DATA_URI, TINY_BMP_DATA_URI],
      ['data:image/svg+xml;charset=utf-8;base64,PHN2Zy8+', 'data:image/svg+xml;base64,PHN2Zy8+'],
      [SVG_UTF8_DATA_URI, SVG_UTF8_DATA_URI]
    ] as const

    for (const [input, expected] of validSources) {
      expect(
        readNativeChatVisualFrameMessage(
          {
            channel: CHANNEL,
            type: NATIVE_CHAT_VISUAL_OPEN_IMAGE_TYPE,
            src: input,
            alt: '  Shot  '
          },
          CHANNEL
        )
      ).toEqual({ kind: 'open-image', src: expected, alt: 'Shot' })
    }

    expect(
      readNativeChatVisualOpenImageMessage(
        {
          channel: CHANNEL,
          type: NATIVE_CHAT_VISUAL_OPEN_IMAGE_TYPE,
          src: TINY_PNG_DATA_URI,
          alt: '🎉'.repeat(520)
        },
        CHANNEL
      )
    ).toEqual({ kind: 'open-image', src: TINY_PNG_DATA_URI, alt: '🎉'.repeat(512) })

    expect(
      readNativeChatVisualOpenImageMessage(
        {
          channel: CHANNEL,
          type: NATIVE_CHAT_VISUAL_OPEN_IMAGE_TYPE,
          src: TINY_PNG_DATA_URI,
          alt: 42
        },
        CHANNEL
      )
    ).toEqual({ kind: 'open-image', src: TINY_PNG_DATA_URI, alt: '' })
  })

  it('enforces the exact 8 MiB raw decoded-byte limit independently of the encoded-length ceiling', () => {
    const pngHeader1x1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJ'
    // 8 MiB (8,388,608 bytes) encodes to 11,184,812 base64 chars with 1 trailing '=' padding char.
    const exact8MbBase64 = `${pngHeader1x1}${'A'.repeat(11_184_811 - pngHeader1x1.length)}=`
    const exact8MbUri = `data:image/png;base64,${exact8MbBase64}`

    expect(
      readNativeChatVisualFrameMessage(
        {
          channel: CHANNEL,
          type: NATIVE_CHAT_VISUAL_OPEN_IMAGE_TYPE,
          src: exact8MbUri,
          alt: '8MB'
        },
        CHANNEL
      )
    ).toEqual({ kind: 'open-image', src: exact8MbUri, alt: '8MB' })

    // 8 MiB + 1 byte (8,388,609 decoded bytes) still fits inside the +1024 encoded-length cap, but must fail raw-byte check.
    const oneByteOverBase64 = `${pngHeader1x1}${'A'.repeat(11_184_812 - pngHeader1x1.length)}`
    expect(
      readNativeChatVisualFrameMessage(
        {
          channel: CHANNEL,
          type: NATIVE_CHAT_VISUAL_OPEN_IMAGE_TYPE,
          src: `data:image/png;base64,${oneByteOverBase64}`
        },
        CHANNEL
      )
    ).toBeNull()

    // Non-base64 SVG exceeding 8 MiB UTF-8 bytes must also be rejected.
    const over8MbSvg = `data:image/svg+xml;charset=utf-8,<svg>${'a'.repeat(8 * 1024 * 1024)}</svg>`
    expect(
      readNativeChatVisualFrameMessage(
        { channel: CHANNEL, type: NATIVE_CHAT_VISUAL_OPEN_IMAGE_TYPE, src: over8MbSvg },
        CHANNEL
      )
    ).toBeNull()
  })

  it('rejects non-data URLs, disallowed MIME types, malformed base64, unreadable headers, non-SVG payloads, and oversized PNG/AVIF dimensions', () => {
    const rejected = [
      'https://cdn.jsdelivr.net/gh/example/logo.png',
      'http://127.0.0.1:8080/secret.png',
      'file:///Users/alice/secret.png',
      'orca-media://grant-1/image.png',
      'blob:null/1234',
      'javascript:alert(1)',
      'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==',
      'data:image/x-icon;base64,AAABAAEAEBAAAAEAIABoBAAAFgAAACgAAAAQAAAAIAAAAAEAIAAAAAAAAAQAABILAAASCwAAAAAAAAAAAAD///8A',
      'data:image/png,not-base64',
      'data:image/avif,not-base64',
      'data:image/png;base64,invalid*chars!',
      'data:image/png;base64,',
      'data:image/png;base64,iVBORw0KGgo=',
      'data:image/svg+xml;charset=utf-8,   ',
      'data:image/svg+xml;charset=utf-8,<html><script>alert(1)</script></html>',
      'data:image/svg+xml;base64,PGh0bWw+PC9odG1sPg==',
      OVERSIZED_PNG_DATA_URI,
      OVERSIZED_AVIF_DATA_URI,
      OVERSIZED_AVIF_GRID_DATA_URI,
      MISSING_ISPE_AVIF_DATA_URI
    ]

    for (const src of rejected) {
      expect(
        readNativeChatVisualFrameMessage(
          { channel: CHANNEL, type: NATIVE_CHAT_VISUAL_OPEN_IMAGE_TYPE, src },
          CHANNEL
        )
      ).toBeNull()
    }

    expect(
      readNativeChatVisualFrameMessage(
        {
          channel: 'wrong-channel',
          type: NATIVE_CHAT_VISUAL_OPEN_IMAGE_TYPE,
          src: TINY_PNG_DATA_URI
        },
        CHANNEL
      )
    ).toBeNull()
  })

  it('advertises low-specificity zoom cursor CSS only for data:image/ and blob: sources in both CSP modes', () => {
    for (const allowExternalOrigins of [false, true]) {
      const doc = buildNativeChatVisualDocument({
        html: `<img src="${TINY_PNG_DATA_URI}">`,
        channel: CHANNEL,
        theme: THEME,
        allowExternalOrigins
      })
      expect(doc).toContain(':where(img[src^="data:image/" i],img[src^="blob:" i]){cursor:zoom-in}')
      expect(doc).not.toContain(':where(img){cursor:zoom-in}')
      expect(doc).toContain(
        ':where(a,button,label,summary,[role="button"],[role="link"],[onclick]) :where(img[src^="data:image/" i],img[src^="blob:" i]),:where(img[role="button"],img[role="link"],img[onclick]){cursor:inherit}'
      )
    }
  })

  it('forwards trusted primary clicks after propagation, respects later document/window preventDefault, preserves surrogate pairs, and ignores exclusions', () => {
    vi.useFakeTimers()
    const boundaryAlt = `${'a'.repeat(511)}🎉`
    const overflowAlt = `${'a'.repeat(512)}🎉`
    const mounted = mountShellBootstrap(
      [
        `<img id="plain" src="${TINY_PNG_DATA_URI}" alt=" Architecture diagram ">`,
        `<img id="surrogate-fit" src="${TINY_PNG_DATA_URI}" alt="${boundaryAlt}">`,
        `<img id="surrogate-cut" src="${TINY_PNG_DATA_URI}" alt="${overflowAlt}">`,
        `<img id="doc-cancelled" src="${TINY_PNG_DATA_URI}" alt="Doc cancelled">`,
        `<img id="win-cancelled" src="${TINY_PNG_DATA_URI}" alt="Win cancelled">`,
        `<a href="https://example.com"><img id="in-link" src="${TINY_PNG_DATA_URI}"></a>`,
        `<button type="button"><img id="in-button" src="${TINY_PNG_DATA_URI}"></button>`,
        `<label><img id="in-label" src="${TINY_PNG_DATA_URI}"></label>`,
        `<details><summary><img id="in-summary" src="${TINY_PNG_DATA_URI}"></summary><img id="in-details" src="${TINY_PNG_DATA_URI}" alt="Expanded"></details>`,
        `<div role="button"><img id="in-role-button" src="${TINY_PNG_DATA_URI}"></div>`,
        `<div role="link"><img id="in-role-link" src="${TINY_PNG_DATA_URI}"></div>`,
        `<div onclick="void 0"><img id="in-onclick" src="${TINY_PNG_DATA_URI}"></div>`,
        `<img id="self-onclick" onclick="void 0" src="${TINY_PNG_DATA_URI}">`,
        `<img id="https-img" src="https://cdn.jsdelivr.net/gh/example/logo.png">`,
        `<img id="file-img" src="file:///etc/passwd">`,
        `<img id="media-img" src="orca-media://grant/shot.png">`
      ].join(''),
      false
    )
    const onLateDocClick = (event: Event): void => {
      if (event.target === document.getElementById('doc-cancelled')) {
        event.preventDefault()
      }
    }
    const onLateWinClick = (event: Event): void => {
      if (event.target === document.getElementById('win-cancelled')) {
        event.preventDefault()
      }
    }
    // Registered AFTER bootstrap to mirror visual-authored scripts.
    document.addEventListener('click', onLateDocClick)
    window.addEventListener('click', onLateWinClick)
    try {
      dispatchClick(document.getElementById('plain')!)
      dispatchClick(document.getElementById('surrogate-fit')!)
      dispatchClick(document.getElementById('surrogate-cut')!)
      dispatchClick(document.getElementById('in-details')!)

      // Later document/window listeners calling preventDefault must suppress open-image.
      dispatchClick(document.getElementById('doc-cancelled')!)
      dispatchClick(document.getElementById('win-cancelled')!)

      for (const id of [
        'in-link',
        'in-button',
        'in-label',
        'in-summary',
        'in-role-button',
        'in-role-link',
        'in-onclick',
        'self-onclick',
        'https-img',
        'file-img',
        'media-img'
      ]) {
        dispatchClick(document.getElementById(id)!)
      }
      const plain = document.getElementById('plain')!
      dispatchClick(plain, { button: 2 })
      dispatchClick(plain, { button: 1 })
      dispatchClick(plain, { metaKey: true })
      dispatchClick(plain, { ctrlKey: true })
      dispatchClick(plain, { shiftKey: true })
      dispatchClick(plain, { altKey: true })
      dispatchClick(plain, { trusted: false })

      vi.runAllTimers()

      const parsed = mounted.messages
        .map((msg) => readNativeChatVisualFrameMessage(msg, CHANNEL))
        .filter((msg) => msg?.kind === 'open-image')

      expect(parsed).toEqual([
        { kind: 'open-image', src: TINY_PNG_DATA_URI, alt: 'Architecture diagram' },
        { kind: 'open-image', src: TINY_PNG_DATA_URI, alt: boundaryAlt },
        { kind: 'open-image', src: TINY_PNG_DATA_URI, alt: 'a'.repeat(512) },
        { kind: 'open-image', src: TINY_PNG_DATA_URI, alt: 'Expanded' }
      ])
    } finally {
      document.removeEventListener('click', onLateDocClick)
      window.removeEventListener('click', onLateWinClick)
      mounted.cleanup()
    }
  })

  it('falls back from oversized PNG blob exports to WebP/JPEG or downscaled canvas, and catches tainted canvases cleanly', () => {
    vi.useFakeTimers()
    const mounted = mountShellBootstrap(
      '<img id="blob-img" src="blob:null/snapshot-1" alt="Canvas shot">',
      true
    )
    const origGetContext = HTMLCanvasElement.prototype.getContext
    try {
      const img = document.getElementById('blob-img')
      if (!(img instanceof HTMLImageElement)) {
        throw new Error('Expected blob img element')
      }
      Object.defineProperties(img, {
        complete: { value: true, configurable: true },
        naturalWidth: { value: 4000, configurable: true },
        naturalHeight: { value: 3000, configurable: true }
      })
      const drawImage = vi.fn()
      Reflect.set(HTMLCanvasElement.prototype, 'getContext', () => ({ drawImage }))

      let mode: 'webp-fallback' | 'downscale-jpeg' | 'tainted' = 'webp-fallback'
      const oversized = `data:image/png;base64,${'A'.repeat(11_184_900)}`
      vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(function (
        this: HTMLCanvasElement,
        type?: string
      ) {
        if (mode === 'tainted') {
          throw new DOMException('Tainted canvases may not be exported', 'SecurityError')
        }
        if (mode === 'webp-fallback') {
          return type === 'image/webp' ? TINY_WEBP_DATA_URI : oversized
        }
        return type === 'image/jpeg' && this.width <= 3000 ? TINY_JPEG_DATA_URI : oversized
      })

      dispatchClick(img)
      vi.runAllTimers()

      mode = 'downscale-jpeg'
      dispatchClick(img)
      vi.runAllTimers()

      mode = 'tainted'
      expect(() => {
        dispatchClick(img)
        vi.runAllTimers()
      }).not.toThrow()

      const parsed = mounted.messages
        .map((msg) => readNativeChatVisualFrameMessage(msg, CHANNEL))
        .filter((msg) => msg?.kind === 'open-image')

      expect(parsed).toEqual([
        { kind: 'open-image', src: TINY_WEBP_DATA_URI, alt: 'Canvas shot' },
        { kind: 'open-image', src: TINY_JPEG_DATA_URI, alt: 'Canvas shot' }
      ])
    } finally {
      Reflect.set(HTMLCanvasElement.prototype, 'getContext', origGetContext)
      mounted.cleanup()
    }
  })
})
