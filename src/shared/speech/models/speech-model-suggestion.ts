import { isOfferedSpeechModel } from './speech-model-retirement'
import { PARAKEET_V3_LANGUAGES } from './dictation-language'
import type { SpeechModelManifest } from '../speech-types'

type SpeechModelSuggestionOptions = {
  selectedModelId?: string
  dictationLanguage?: string
  uiLanguage?: string
  preferredLanguages: readonly string[]
  gpu: boolean
}

function languageCode(tag: string): string {
  return tag.split('/').at(-1)?.trim().toLowerCase().split(/[-_]/)[0] ?? ''
}

function suggestedId({
  preferredLanguages,
  uiLanguage,
  dictationLanguage,
  gpu
}: SpeechModelSuggestionOptions): string {
  const preferences = [...preferredLanguages, uiLanguage ?? '']
    .map(languageCode)
    .filter((language) => language && language !== 'system')
  const languages =
    dictationLanguage && dictationLanguage !== 'auto'
      ? [languageCode(dictationLanguage)]
      : preferences
  if (
    gpu &&
    languages[0] === 'en' &&
    preferences.every((language) => language === 'en')
  ) {
    return 'parakeet-unified-en-0.6b'
  }
  if (languages.every((language) => PARAKEET_V3_LANGUAGES.includes(language))) {
    return 'parakeet-tdt-0.6b-v3-int8'
  }
  if (languages.includes('ar')) {
    return gpu ? 'whisper-large-v3-turbo' : 'nemotron-3.5-asr-streaming-0.6b'
  }
  const multilingual = ['zh', 'yue', 'ja', 'ko', 'th', 'id', 'ms', 'vi', 'tr', 'hi']
  return languages.some((language) => multilingual.includes(language))
    ? 'qwen3-asr-0.6b'
    : 'whisper-large-v3-turbo'
}

export function suggestSpeechModel(
  catalog: readonly SpeechModelManifest[],
  options: SpeechModelSuggestionOptions
): SpeechModelManifest | undefined {
  const find = (id: string) =>
    catalog.find(
      (model) => model.id === id && model.provider === 'local' && isOfferedSpeechModel(model)
    )
  const selected = options.selectedModelId && find(options.selectedModelId)
  return selected || find(suggestedId(options))
}
