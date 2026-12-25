// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  NATIVE_CHAT_VISUAL_OPEN_IMAGE_TYPE,
  readNativeChatVisualOpenImageMessage
} from './native-chat-visual-open-image'
import {
  buildNativeChatVisualDocument,
  readNativeChatVisualFrameMessage
} from './native-chat-visual-shell'

const THEME = { colorScheme: 'dark' as const, tokens: {} }
const CHANNEL = 'visual-chan-1'
// Valid 1x1 PNG (header + IHDR 1x1).
const TINY_PNG_DATA_URI =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
// PNG signature + 40,000 x 40,000 IHDR (exceeds the 32,768px preview safety ceiling).
const OVERSIZED_PNG_DATA_URI = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAnEAAAJxACAIAAAA='
const SVG_UTF8_DATA_URI =
  'data:image/svg+xml;charset=utf-8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%2210%22%20height%3D%2210%22%2F%3E'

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
  // Run the exact generated bootstrap script against this document.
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
    vi.restoreAllMocks()
  })

  it('accepts supported data:image formats, normalizes base64, and clamps alt without splitting emoji', () => {
    const validSources = [
      ['DATA:IMAGE/PNG;BASE64, iVBORw0KGgo=\n', 'data:image/png;base64,iVBORw0KGgo='],
      ['data:image/jpeg;base64,/9j/4AAQ', 'data:image/jpeg;base64,/9j/4AAQ'],
      ['data:image/jpg;base64,/9j/4AAQ', 'data:image/jpg;base64,/9j/4AAQ'],
      [
        'data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==',
        'data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw=='
      ],
      ['data:image/webp;base64,UklGRh4AAABXRUJQ', 'data:image/webp;base64,UklGRh4AAABXRUJQ'],
      ['data:image/avif;base64,AAAAIGZ0eXBhdmlm', 'data:image/avif;base64,AAAAIGZ0eXBhdmlm'],
      [
        'data:image/bmp;base64,Qk06AAAAAAAAADYAAAAoAAAAAQAAAAEAAAABABgAAAAAAAQAAAAAAAAAAAAAAAAAAAAAAAAA////AA==',
        'data:image/bmp;base64,Qk06AAAAAAAAADYAAAAoAAAAAQAAAAEAAAABABgAAAAAAAQAAAAAAAAAAAAAAAAAAAAAAAAA////AA=='
      ],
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

  it('accommodates the full 8 MB raw image base64 payload and rejects payloads past the ceiling', () => {
    // 8 MiB (8,388,608 bytes) encodes to 11,184,812 base64 chars.
    const pngHeader1x1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJ'
    const exact8MbBase64 = pngHeader1x1 + 'A'.repeat(11_184_812 - pngHeader1x1.length)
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

    const overCeilingUri = `data:image/png;base64,${exact8MbBase64}${'A'.repeat(1024)}`
    expect(
      readNativeChatVisualFrameMessage(
        { channel: CHANNEL, type: NATIVE_CHAT_VISUAL_OPEN_IMAGE_TYPE, src: overCeilingUri },
        CHANNEL
      )
    ).toBeNull()
  })

  it('rejects non-data URLs, disallowed MIME types, malformed base64, wrong channels, and oversized raster headers', () => {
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
      'data:image/svg+xml;charset=utf-8,   ',
      OVERSIZED_PNG_DATA_URI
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

  it('embeds low-specificity zoom cursor CSS in both standard and isolated CSP documents', () => {
    for (const allowExternalOrigins of [false, true]) {
      const doc = buildNativeChatVisualDocument({
        html: `<img src="${TINY_PNG_DATA_URI}">`,
        channel: CHANNEL,
        theme: THEME,
        allowExternalOrigins
      })
      expect(doc).toContain(':where(img){cursor:zoom-in}')
      expect(doc).toContain(
        ':where(a,button,label,summary,[role="button"],[role="link"],[onclick]) :where(img),:where(img[role="button"],img[role="link"],img[onclick]){cursor:inherit}'
      )
    }
  })

  it('forwards trusted primary clicks on data:image imgs and ignores interactive ancestors, modifiers, preventDefault, and external URLs', () => {
    const mounted = mountShellBootstrap(
      [
        `<img id="plain" src="${TINY_PNG_DATA_URI}" alt=" Architecture diagram ">`,
        `<img id="handled" src="${TINY_PNG_DATA_URI}" alt="Custom">`,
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
    try {
      const handledImg = document.getElementById('handled')!
      handledImg.addEventListener('click', (event) => event.preventDefault())

      // Clickable standalone image and image inside <details> body (outside <summary>).
      dispatchClick(document.getElementById('plain')!)
      dispatchClick(document.getElementById('in-details')!)

      // Ignored cases: interactive containers, visual preventDefault, modifiers, non-primary, untrusted, external schemes.
      dispatchClick(handledImg)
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

      const parsed = mounted.messages
        .map((msg) => readNativeChatVisualFrameMessage(msg, CHANNEL))
        .filter((msg) => msg?.kind === 'open-image')

      expect(parsed).toEqual([
        { kind: 'open-image', src: TINY_PNG_DATA_URI, alt: 'Architecture diagram' },
        { kind: 'open-image', src: TINY_PNG_DATA_URI, alt: 'Expanded' }
      ])
    } finally {
      mounted.cleanup()
    }
  })

  it('snapshots same-frame blob: images via canvas and catches tainted canvas errors cleanly', () => {
    const mounted = mountShellBootstrap(
      '<img id="blob-img" src="blob:null/snapshot-1" alt="Canvas shot">',
      true
    )
    try {
      const img = document.getElementById('blob-img')
      if (!(img instanceof HTMLImageElement)) {
        throw new Error('Expected blob img element')
      }
      Object.defineProperties(img, {
        complete: { value: true, configurable: true },
        naturalWidth: { value: 16, configurable: true },
        naturalHeight: { value: 12, configurable: true }
      })
      const drawImage = vi.fn()
      let failTainted = false
      const origGetContext = HTMLCanvasElement.prototype.getContext
      Reflect.set(HTMLCanvasElement.prototype, 'getContext', () => ({ drawImage }))
      vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(() => {
        if (failTainted) {
          throw new DOMException('Tainted canvases may not be exported', 'SecurityError')
        }
        return TINY_PNG_DATA_URI
      })
      try {
        dispatchClick(img)
        failTainted = true
        expect(() => dispatchClick(img)).not.toThrow()
      } finally {
        Reflect.set(HTMLCanvasElement.prototype, 'getContext', origGetContext)
      }

      const parsed = mounted.messages
        .map((msg) => readNativeChatVisualFrameMessage(msg, CHANNEL))
        .filter((msg) => msg?.kind === 'open-image')
      expect(drawImage).toHaveBeenCalledTimes(2)
      expect(parsed).toEqual([{ kind: 'open-image', src: TINY_PNG_DATA_URI, alt: 'Canvas shot' }])
    } finally {
      mounted.cleanup()
    }
  })
})
