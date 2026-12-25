// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  isNativeChatVisualOpenImageEnvelope,
  NATIVE_CHAT_VISUAL_OPEN_IMAGE_SVG_MAX_BYTES,
  NATIVE_CHAT_VISUAL_OPEN_IMAGE_TYPE,
  readNativeChatVisualOpenImageMessage
} from './native-chat-visual-open-image'
import { NATIVE_CHAT_VISUAL_IMAGE_MAX_BYTES } from './native-chat-visual-images'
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

const OVERSIZED_PNG_DATA_URI = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAnEAAAJxACAIAAAA='
const OVERSIZED_AVIF_DATA_URI =
  'data:image/avif;base64,AAAAFGZ0eXBhdmlmAAAAAGF2aWYAAAAwbWV0YQAAAAAAAAAkaXBycAAAABxpcGNvAAAAFGlzcGUAAAAAAACcQAAAnEA='
const OVERSIZED_AVIF_GRID_DATA_URI =
  'data:image/avif;base64,AAAAFGZ0eXBhdmlmAAAAAGF2aWYAAABEbWV0YQAAAAAAAAA4aXBycAAAADBpcGNvAAAAFGlzcGUAAAAAAAABAAAAAQAAAAAUaXNwZQAAAAAAAB9AAAAXcA=='
const MISSING_ISPE_AVIF_DATA_URI = 'data:image/avif;base64,AAAAFGZ0eXBhdmlmAAAAAGF2aWY='

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    table[n] = c >>> 0
  }
  return table
})()

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < bytes.length; i += 1) {
    c = CRC32_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length)
  const view = new DataView(out.buffer)
  view.setUint32(0, data.length)
  for (let i = 0; i < 4; i += 1) {
    out[4 + i] = type.charCodeAt(i)
  }
  out.set(data, 8)
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)))
  return out
}

/** Build a complete, CRC-valid 1x1 RGBA PNG (`IHDR` + `IDAT` + `tEXt` + `IEND`) of exact byte size. */
function buildCompletePngDataUri(targetBytes: number): string {
  const signature = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const ihdr = pngChunk('IHDR', Uint8Array.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0]))
  // Stored zlib block for 1x1 RGBA pixel (filter=0, r=0, g=0, b=0, a=255) + Adler-32.
  const idat = pngChunk(
    'IDAT',
    Uint8Array.from([
      0x78, 0x01, 0x01, 0x05, 0x00, 0xfa, 0xff, 0x00, 0x00, 0x00, 0x00, 0xff, 0x01, 0x04, 0x01, 0x00
    ])
  )
  const iend = pngChunk('IEND', new Uint8Array(0))
  const padDataLen = targetBytes - (signature.length + ihdr.length + idat.length + iend.length + 12)
  const padData = new Uint8Array(padDataLen)
  padData.set([0x70, 0x61, 0x64, 0x00], 0) // "pad\0"
  padData.fill(0x61, 4)
  const text = pngChunk('tEXt', padData)
  const full = new Uint8Array(targetBytes)
  let offset = 0
  for (const part of [signature, ihdr, idat, text, iend]) {
    full.set(part, offset)
    offset += part.length
  }
  return `data:image/png;base64,${Buffer.from(full).toString('base64')}`
}

function isoBox(type: string, body: Uint8Array): Uint8Array {
  const out = new Uint8Array(8 + body.length)
  const view = new DataView(out.buffer)
  view.setUint32(0, out.length)
  for (let i = 0; i < 4; i += 1) {
    out[4 + i] = type.charCodeAt(i)
  }
  out.set(body, 8)
  return out
}

function ispeBox(width: number, height: number): Uint8Array {
  const body = new Uint8Array(12)
  const view = new DataView(body.buffer)
  view.setUint32(4, width)
  view.setUint32(8, height)
  return isoBox('ispe', body)
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

function buildAvifDataUri(ipcoChildren: Uint8Array[], trailing: Uint8Array[] = []): string {
  const ftyp = isoBox('ftyp', new TextEncoder().encode('avif\0\0\0\0avif'))
  const ipco = isoBox('ipco', concatBytes(ipcoChildren))
  const iprp = isoBox('iprp', ipco)
  const meta = isoBox('meta', concatBytes([new Uint8Array(4), iprp]))
  return `data:image/avif;base64,${Buffer.from(concatBytes([ftyp, meta, ...trailing])).toString('base64')}`
}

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

  it('accepts supported formats with valid bounds, decodes mixed-percent SVGs, and bounds alt without splitting emoji', () => {
    const mixedPercentSvg = 'data:image/svg+xml,%3Csvg width="100%" height="100%"></svg>'
    const malformedPercentSvg = 'data:image/svg+xml,%3Csvg%20width%3D%22100%25%22%3E%ZZ%3C/svg%3E'
    const dataAttrSvg =
      'data:image/svg+xml;charset=utf-8,<svg data-width="40000" data-height="40000" width="100" height="100"></svg>'
    const quotedAttrSvg =
      'data:image/svg+xml;charset=utf-8,<svg aria-label=\'width="40000" >\' width="100" height="100"></svg>'
    const scientificSvg = 'data:image/svg+xml;charset=utf-8,<svg width="1e2" height="2e2"></svg>'
    const signedUnitSvg = 'data:image/svg+xml;charset=utf-8,<svg width="+120px" height="2in"></svg>'
    const viewBoxOnlySvg = 'data:image/svg+xml;charset=utf-8,<svg viewBox="0 0 100 100"></svg>'
    const avifWithMdat = buildAvifDataUri([ispeBox(64, 32)], [isoBox('mdat', new Uint8Array(8192))])
    const avifAtBoundaryWithMdat = buildAvifDataUri(
      [ispeBox(64, 32)],
      [isoBox('free', new Uint8Array(4096 - 20 - 48 - 8)), isoBox('mdat', new Uint8Array(8192))]
    )
    const validSources = [
      [`DATA:IMAGE/PNG;BASE64, ${TINY_PNG_BASE64}\n`, TINY_PNG_DATA_URI],
      [TINY_JPEG_DATA_URI, TINY_JPEG_DATA_URI],
      [TINY_JPG_DATA_URI, TINY_JPG_DATA_URI],
      [TINY_GIF_DATA_URI, TINY_GIF_DATA_URI],
      [TINY_WEBP_DATA_URI, TINY_WEBP_DATA_URI],
      [TINY_AVIF_DATA_URI, TINY_AVIF_DATA_URI],
      [avifWithMdat, avifWithMdat],
      [avifAtBoundaryWithMdat, avifAtBoundaryWithMdat],
      [TINY_BMP_DATA_URI, TINY_BMP_DATA_URI],
      ['data:image/svg+xml;charset=utf-8;base64,PHN2Zy8+', 'data:image/svg+xml;base64,PHN2Zy8+'],
      [SVG_UTF8_DATA_URI, SVG_UTF8_DATA_URI],
      [mixedPercentSvg, mixedPercentSvg],
      [malformedPercentSvg, malformedPercentSvg],
      [dataAttrSvg, dataAttrSvg],
      [quotedAttrSvg, quotedAttrSvg],
      [scientificSvg, scientificSvg],
      [signedUnitSvg, signedUnitSvg],
      [viewBoxOnlySvg, viewBoxOnlySvg]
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
          alt: `   ${'a'.repeat(511)}🎉${'b'.repeat(50_000)}`
        },
        CHANNEL
      )
    ).toEqual({ kind: 'open-image', src: TINY_PNG_DATA_URI, alt: `${'a'.repeat(511)}🎉` })

    expect(
      readNativeChatVisualOpenImageMessage(
        {
          channel: CHANNEL,
          type: NATIVE_CHAT_VISUAL_OPEN_IMAGE_TYPE,
          src: TINY_PNG_DATA_URI,
          alt: 'x'.repeat(200_000)
        },
        CHANNEL
      )
    ).toEqual({ kind: 'open-image', src: TINY_PNG_DATA_URI, alt: 'x'.repeat(512) })
  })

  it('enforces exact 8 MiB raw decoded bytes on complete PNGs and 1 MiB cap on SVGs', () => {
    const exact8MbPng = buildCompletePngDataUri(NATIVE_CHAT_VISUAL_IMAGE_MAX_BYTES)
    expect(
      readNativeChatVisualFrameMessage(
        {
          channel: CHANNEL,
          type: NATIVE_CHAT_VISUAL_OPEN_IMAGE_TYPE,
          src: exact8MbPng,
          alt: '8MB'
        },
        CHANNEL
      )
    ).toEqual({ kind: 'open-image', src: exact8MbPng, alt: '8MB' })

    const over8MbPng = buildCompletePngDataUri(NATIVE_CHAT_VISUAL_IMAGE_MAX_BYTES + 1)
    expect(
      readNativeChatVisualFrameMessage(
        { channel: CHANNEL, type: NATIVE_CHAT_VISUAL_OPEN_IMAGE_TYPE, src: over8MbPng },
        CHANNEL
      )
    ).toBeNull()

    const over1MbSvg = `data:image/svg+xml;charset=utf-8,<svg>${'a'.repeat(NATIVE_CHAT_VISUAL_OPEN_IMAGE_SVG_MAX_BYTES)}</svg>`
    expect(
      readNativeChatVisualFrameMessage(
        { channel: CHANNEL, type: NATIVE_CHAT_VISUAL_OPEN_IMAGE_TYPE, src: over1MbSvg },
        CHANNEL
      )
    ).toBeNull()
  })

  it('fails closed on AVIF box-budget exhaustion, truncated containers, oversized dimensions, and disallowed inputs', () => {
    // Small ispe followed by 510 free boxes and a hidden oversized ispe exceeds the 512-box scan budget.
    const freeBoxes = Array.from({ length: 510 }, () => isoBox('free', new Uint8Array(0)))
    const budgetExhaustedAvif = buildAvifDataUri([
      ispeBox(16, 16),
      ...freeBoxes,
      ispeBox(40_000, 40_000)
    ])

    // Truncated ipco container whose declared size exceeds available bytes after a valid small ispe.
    const ftyp = isoBox('ftyp', new TextEncoder().encode('avif\0\0\0\0avif'))
    const truncatedIpco = new Uint8Array(36)
    const truncView = new DataView(truncatedIpco.buffer)
    truncView.setUint32(0, 200)
    truncatedIpco.set(new TextEncoder().encode('ipco'), 4)
    truncatedIpco.set(ispeBox(16, 16), 8)
    const truncatedAvif = `data:image/avif;base64,${Buffer.from(
      concatBytes([
        ftyp,
        isoBox('meta', concatBytes([new Uint8Array(4), isoBox('iprp', truncatedIpco)]))
      ])
    ).toString('base64')}`

    // Top-level ispe outside meta/iprp/ipco must not satisfy AVIF validation.
    const strayIspeAvif = `data:image/avif;base64,${Buffer.from(
      concatBytes([ftyp, ispeBox(16, 16)])
    ).toString('base64')}`

    // Valid ispe + free padding ending at exact byte 4096 followed by a second meta with an oversized ispe.
    const validMeta = isoBox(
      'meta',
      concatBytes([new Uint8Array(4), isoBox('iprp', isoBox('ipco', ispeBox(16, 16)))])
    )
    const exactBoundaryFree = isoBox(
      'free',
      new Uint8Array(4096 - ftyp.length - validMeta.length - 8)
    )
    const hiddenOversizedMeta = isoBox(
      'meta',
      concatBytes([new Uint8Array(4), isoBox('iprp', isoBox('ipco', ispeBox(40_000, 40_000)))])
    )
    const boundaryBypassAvif = `data:image/avif;base64,${Buffer.from(
      concatBytes([ftyp, validMeta, exactBoundaryFree, hiddenOversizedMeta])
    ).toString('base64')}`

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
      'data:image/svg+xml;charset=utf-8,<svg width="40000" height="40000"></svg>',
      'data:image/svg+xml;charset=utf-8,<svg aria-label=">" width="40000" height="100"></svg>',
      'data:image/svg+xml;charset=utf-8,<svg width="100" height="40000"></svg>',
      'data:image/svg+xml;charset=utf-8,<svg width="1000in" height="1000in"></svg>',
      'data:image/svg+xml;charset=utf-8,<svg width="4e4"></svg>',
      'data:image/svg+xml;charset=utf-8,<svg width="&#57;9999"></svg>',
      'data:image/svg+xml;charset=utf-8,<svg width="&#x39;9999"></svg>',
      'data:image/svg+xml;charset=utf-8,<svg width="+99999"></svg>',
      'data:image/svg+xml;charset=utf-8,<svg width="99999em"></svg>',
      'data:image/svg+xml;charset=utf-8,<svg width="400in"></svg>',
      'data:image/svg+xml;charset=utf-8,<svg width="10000%"></svg>',
      `data:image/svg+xml;charset=utf-8,<svg width="1${' '.repeat(3500)}!"></svg>`,
      OVERSIZED_PNG_DATA_URI,
      OVERSIZED_AVIF_DATA_URI,
      OVERSIZED_AVIF_GRID_DATA_URI,
      MISSING_ISPE_AVIF_DATA_URI,
      budgetExhaustedAvif,
      truncatedAvif,
      strayIspeAvif,
      boundaryBypassAvif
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

  it('defers clicks past propagation, respects later preventDefault and src swaps, preserves surrogate pairs, and ignores exclusions', () => {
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
        `<img id="src-swapped" src="${TINY_PNG_DATA_URI}" alt="Swapped">`,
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
      if (event.target === document.getElementById('src-swapped')) {
        document.getElementById('src-swapped')?.setAttribute('src', TINY_JPEG_DATA_URI)
      }
    }
    const onLateWinClick = (event: Event): void => {
      if (event.target === document.getElementById('win-cancelled')) {
        event.preventDefault()
      }
    }
    document.addEventListener('click', onLateDocClick)
    window.addEventListener('click', onLateWinClick)
    try {
      dispatchClick(document.getElementById('plain')!)
      dispatchClick(document.getElementById('surrogate-fit')!)
      dispatchClick(document.getElementById('surrogate-cut')!)
      dispatchClick(document.getElementById('in-details')!)

      dispatchClick(document.getElementById('doc-cancelled')!)
      dispatchClick(document.getElementById('win-cancelled')!)
      dispatchClick(document.getElementById('src-swapped')!)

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
