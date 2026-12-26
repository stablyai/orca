import { describe, expect, it } from 'vitest'
import {
  NATIVE_CHAT_VISUAL_OPEN_IMAGE_SCRIPT,
  NATIVE_CHAT_VISUAL_OPEN_IMAGE_TYPE,
  readNativeChatVisualOpenImage
} from './native-chat-visual-open-image'

function read(src: unknown, channel = 'c'): unknown {
  return readNativeChatVisualOpenImage(
    { channel, type: NATIVE_CHAT_VISUAL_OPEN_IMAGE_TYPE, src, alt: 'shot' },
    'c'
  )
}

describe('readNativeChatVisualOpenImage', () => {
  it('admits only inline image data from its own channel', () => {
    expect(read('data:image/png;base64,AAAA')).toEqual({
      src: 'data:image/png;base64,AAAA',
      alt: 'shot'
    })
    expect(read('data:image/png;base64,AAAA', 'other')).toBeNull()
    expect(read('https://example.com/a.png')).toBeNull()
    expect(read('file:///etc/passwd')).toBeNull()
    expect(read('orca-media://x/a.png')).toBeNull()
    expect(read('blob:null/1234')).toBeNull()
    expect(read('data:text/html,<p>')).toBeNull()
  })

  it('admits an 8 MB image once base64-encoded, and nothing larger', () => {
    const encoded = (bytes: number): string =>
      `data:image/svg+xml;base64,${Buffer.alloc(bytes).toString('base64')}`
    expect(read(encoded(8 * 1024 * 1024))).not.toBeNull()
    expect(read(encoded(8 * 1024 * 1024 + 256))).toBeNull()
  })
})

const REDRAWN = 'data:image/png;base64,REDRAWN'

/** Clicks an image with `src` through the shell script; the canvas never taints, as for a CORS-approved image. */
function clickImage(src: string, container?: string): unknown[] {
  const sent: unknown[] = []
  let onClick: (event: unknown) => void = () => {}
  const document = {
    addEventListener: (_type: string, listener: (event: unknown) => void) => {
      onClick = listener
    },
    createElement: () => ({
      getContext: () => ({ drawImage: () => {} }),
      toDataURL: () => REDRAWN
    })
  }
  const closest = (selector: string): object | null =>
    container && selector.split(',').includes(container) ? {} : null
  const image = { tagName: 'IMG', currentSrc: src, alt: 'pin', closest }
  const run = new Function('document', 'send', 'setTimeout', NATIVE_CHAT_VISUAL_OPEN_IMAGE_SCRIPT)
  run(
    document,
    (message: unknown) => sent.push(message),
    (callback: () => void) => callback()
  )
  onClick({ target: image, isTrusted: true, button: 0, defaultPrevented: false })
  return sent
}

describe('NATIVE_CHAT_VISUAL_OPEN_IMAGE_SCRIPT', () => {
  it('opens inline and blob images but leaves external ones alone, even CORS-approved', () => {
    const type = NATIVE_CHAT_VISUAL_OPEN_IMAGE_TYPE
    expect(clickImage('data:image/png;base64,AAAA')).toEqual([
      { type, src: 'data:image/png;base64,AAAA', alt: 'pin' }
    ])
    expect(clickImage('blob:null/1234')).toEqual([{ type, src: REDRAWN, alt: 'pin' }])
    expect(
      clickImage('https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/images/marker-icon.png')
    ).toEqual([])
  })

  it.each(['a', 'button', 'label', 'summary', '[onclick]', '[role=button]', '[role=link]'])(
    'leaves an image inside %s to that element',
    (container) => {
      expect(clickImage('data:image/png;base64,AAAA', container)).toEqual([])
    }
  )
})
