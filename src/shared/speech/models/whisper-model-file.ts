import type { SpeechModelManifest } from '../speech-types'

/** The catalog row for a Whisper model file the user already has; Orca reads it where it is. */
export const WHISPER_FILE_MODEL_ID = 'whisper-file'

/** transcribe-cpp's GGUF, or the legacy whisper.cpp `ggml-*.bin` it also loads. */
export const WHISPER_MODEL_FILE_EXTENSIONS = ['gguf', 'bin'] as const

/** SpeechModelState.error for a chosen file that is no longer there. */
export const WHISPER_MODEL_FILE_MISSING_ERROR = 'whisper_model_file_missing'

/** Dictation's start error for that file; phones treat every voice_model_not_ready: code as setup. */
export const WHISPER_MODEL_FILE_MISSING_START_ERROR = 'voice_model_not_ready:file-missing'

export type WhisperModelFileFailure =
  /** Not readable at all, or no model header. */
  | { reason: 'unreadable' }
  /** A model transcribe-cpp may load, but not a Whisper one (a VAD, Parakeet, ...). */
  | { reason: 'not-whisper' }
  /** The speech engine could not load it. */
  | { reason: 'load-failed'; error: string }
  /** Loads, but does not transcribe the dictation language (an English-only model for Korean). */
  | { reason: 'language'; language: string }

/** A load check that passed reports the file's Whisper languages. */
export type WhisperModelFileProbe = { languages: readonly string[] } | WhisperModelFileFailure

/**
 * The file model as the chosen file has it, so a dictation language the file lacks falls back to
 * auto-detect, as it does for every other model.
 */
export function withWhisperModelFileLanguages<
  M extends Pick<SpeechModelManifest, 'id' | 'languages' | 'dictationLanguages'>
>(manifest: M, languages: readonly string[] | undefined): M {
  if (manifest.id !== WHISPER_FILE_MODEL_ID || !languages) {
    return manifest
  }
  return {
    ...manifest,
    languages,
    dictationLanguages: manifest.dictationLanguages?.filter((code) => languages.includes(code))
  }
}

export type WhisperModelFileChoice =
  | { status: 'canceled' }
  | { status: 'ok'; path: string }
  | ({ status: 'error' } & WhisperModelFileFailure)

/** Bytes readWhisperModelFileFormat needs from the start of the file. */
export const WHISPER_MODEL_FILE_HEADER_BYTES = 44

// whisper.cpp's legacy header: magic, then n_vocab, n_audio_ctx, ... n_mels as int32 (whisper.cpp `whisper_hparams`).
const GGML_MAGIC = 0x67676d6c
const GGUF_MAGIC = 0x46554747
const WHISPER_AUDIO_CTX = 1500
const WHISPER_MEL_BANDS = new Set([80, 128])
// English-only Whisper vocabularies have 51864 tokens; multilingual ones 51865 or 51866.
const WHISPER_MIN_VOCAB = 51864

/** Which container the bytes start with; null for anything that is neither a GGUF nor a whisper.cpp model. */
export function readWhisperModelFileFormat(header: Uint8Array): 'gguf' | 'ggml' | null {
  if (header.byteLength < WHISPER_MODEL_FILE_HEADER_BYTES) {
    return null
  }
  const view = new DataView(header.buffer, header.byteOffset, header.byteLength)
  const magic = view.getUint32(0, true)
  if (magic === GGUF_MAGIC) {
    return 'gguf'
  }
  if (magic !== GGML_MAGIC) {
    return null
  }
  // Other ggml files share the magic (whisper.cpp's Silero VAD), so the hyperparameters must be Whisper's.
  const vocab = view.getInt32(4, true)
  const audioCtx = view.getInt32(8, true)
  const melBands = view.getInt32(40, true)
  return vocab >= WHISPER_MIN_VOCAB &&
    audioCtx === WHISPER_AUDIO_CTX &&
    WHISPER_MEL_BANDS.has(melBands)
    ? 'ggml'
    : null
}

/** The file name a path ends in, for display; the renderer has no node:path. */
export function whisperModelFileName(path: string): string {
  return path.split(/[\\/]/).pop() || path
}
