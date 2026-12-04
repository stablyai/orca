import { describe, expect, it } from 'vitest'
import {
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
    expect(read(`data:image/png;base64,${'A'.repeat(8 * 1024 * 1024)}`)).toBeNull()
  })
})
