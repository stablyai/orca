import { describe, expect, it } from 'vitest'
import {
  readWhisperModelFileFormat,
  WHISPER_MODEL_FILE_HEADER_BYTES,
  whisperModelFileName
} from './whisper-model-file'

// whisper.cpp's legacy header: 'lmgg', then int32 n_vocab, n_audio_ctx, ... n_mels at byte 40.
function ggmlHeader({ vocab = 51866, audioCtx = 1500, mels = 128 } = {}): Uint8Array {
  const header = new Uint8Array(WHISPER_MODEL_FILE_HEADER_BYTES)
  const view = new DataView(header.buffer)
  view.setUint32(0, 0x67676d6c, true)
  view.setInt32(4, vocab, true)
  view.setInt32(8, audioCtx, true)
  view.setInt32(40, mels, true)
  return header
}

describe('readWhisperModelFileFormat', () => {
  it('accepts whisper.cpp models, multilingual or English-only, with 80 or 128 mel bands', () => {
    expect(readWhisperModelFileFormat(ggmlHeader())).toBe('ggml')
    expect(readWhisperModelFileFormat(ggmlHeader({ vocab: 51865, mels: 80 }))).toBe('ggml')
    expect(readWhisperModelFileFormat(ggmlHeader({ vocab: 51864, mels: 80 }))).toBe('ggml')
  })

  it('rejects other ggml files that share the magic, such as a VAD', () => {
    expect(readWhisperModelFileFormat(ggmlHeader({ vocab: 0, audioCtx: 0, mels: 0 }))).toBeNull()
    expect(readWhisperModelFileFormat(ggmlHeader({ audioCtx: 3000 }))).toBeNull()
    expect(readWhisperModelFileFormat(ggmlHeader({ mels: 64 }))).toBeNull()
  })

  it('leaves GGUF files to the engine, which reads their architecture', () => {
    const header = new Uint8Array(WHISPER_MODEL_FILE_HEADER_BYTES)
    header.set(new TextEncoder().encode('GGUF'))
    expect(readWhisperModelFileFormat(header)).toBe('gguf')
  })

  it('rejects text, other binaries and files shorter than the header', () => {
    const text = new TextEncoder().encode('not a model, just some text in a file ......')
    expect(readWhisperModelFileFormat(text)).toBeNull()
    expect(readWhisperModelFileFormat(ggmlHeader().subarray(0, 12))).toBeNull()
    expect(readWhisperModelFileFormat(new Uint8Array(0))).toBeNull()
  })

  it('reads a header that starts partway into a larger buffer', () => {
    const buffer = new Uint8Array(WHISPER_MODEL_FILE_HEADER_BYTES + 3)
    buffer.set(ggmlHeader(), 3)
    expect(readWhisperModelFileFormat(buffer.subarray(3))).toBe('ggml')
  })
})

describe('whisperModelFileName', () => {
  it('shows the file name from a POSIX or Windows path', () => {
    expect(whisperModelFileName('/Users/me/Models/ggml-large-v3-turbo-q8_0.bin')).toBe(
      'ggml-large-v3-turbo-q8_0.bin'
    )
    expect(whisperModelFileName('C:\\Models\\ggml-small.bin')).toBe('ggml-small.bin')
  })
})
