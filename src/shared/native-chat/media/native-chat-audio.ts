import type { NativeChatBlock, NativeChatTextBlock } from '../native-chat-types'

export const MAX_AUDIO_DATA_URL_BYTES = 3 * 1024 * 1024

export function audioPlaceholder(): NativeChatTextBlock {
  return { type: 'text', text: '[Audio]', presentation: 'audio' }
}

export function audioDisplayBlocks(blocks: NativeChatBlock[]): NativeChatBlock[] {
  return blocks.some((block) => block.type === 'audio')
    ? blocks.map((block) => (block.type === 'audio' ? audioPlaceholder() : block))
    : blocks
}

const WAV_PREFIX = 'data:audio/wav;base64,'

/** Accept the recorder's canonical mono PCM16 WAV, with no extra chunks or trailing bytes. */
export function isNativeChatWav(dataUrl: string): boolean {
  if (dataUrl.length > MAX_AUDIO_DATA_URL_BYTES || !dataUrl.startsWith(WAV_PREFIX)) {
    return false
  }
  const encoded = dataUrl.slice(WAV_PREFIX.length)
  let binary: string
  try {
    binary = atob(encoded)
  } catch {
    return false
  }
  if (binary.length <= 44 || binary.length % 2 !== 0 || btoa(binary) !== encoded) {
    return false
  }
  const header = new DataView(Uint8Array.from(binary.slice(0, 44), (c) => c.charCodeAt(0)).buffer)
  const sampleRate = header.getUint32(24, true)
  return (
    binary.startsWith('RIFF') &&
    header.getUint32(4, true) === binary.length - 8 &&
    binary.startsWith('WAVEfmt ', 8) &&
    header.getUint32(16, true) === 16 &&
    header.getUint16(20, true) === 1 &&
    header.getUint16(22, true) === 1 &&
    sampleRate === 16_000 &&
    header.getUint32(28, true) === sampleRate * 2 &&
    header.getUint16(32, true) === 2 &&
    header.getUint16(34, true) === 16 &&
    binary.startsWith('data', 36) &&
    header.getUint32(40, true) === binary.length - 44
  )
}
