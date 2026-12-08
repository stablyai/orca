import { isOfferedSpeechModel } from './speech-model-retirement'
import type { SpeechModelManifest } from '../speech-types'

type SpeechModelSuggestionOptions = {
  selectedModelId?: string
  dictationLanguage?: string
  uiLanguage?: string
  favorAccuracy: boolean
}

function languageCode(tag: string): string {
  return tag.split('/').at(-1)?.trim().toLowerCase().split(/[-_]/)[0] ?? ''
}

export function suggestSpeechModel(
  catalog: readonly SpeechModelManifest[],
  language: string | readonly string[],
  {
    selectedModelId,
    uiLanguage,
    dictationLanguage,
    favorAccuracy: gpu
  }: SpeechModelSuggestionOptions
): SpeechModelManifest | undefined {
  const offered = catalog.filter(
    (model) => model.provider === 'local' && isOfferedSpeechModel(model)
  )
  const selected = offered.find((model) => model.id === selectedModelId)
  if (selected) {
    return selected
  }
  const preferredLanguages = typeof language === 'string' ? [language] : language
  const preferences = [...preferredLanguages, uiLanguage ?? '']
    .map(languageCode)
    .filter((language) => language && language !== 'system')
  const languages =
    dictationLanguage && dictationLanguage !== 'auto'
      ? [languageCode(dictationLanguage)]
      : preferences
  const englishOnly = languages[0] === 'en' && preferences.every((code) => code === 'en')
  const candidates = offered.filter(
    (model) =>
      !model.hiddenByDefault &&
      model.id !== 'whisper-tiny' &&
      (model.id !== 'parakeet-unified-en-0.6b' || (gpu && englishOnly))
  )
  const find = (id: string) => candidates.find((model) => model.id === id)
  const covers = (model: SpeechModelManifest) =>
    languages.every((code) => model.languages.includes(code))
  const turbo = find('whisper-large-v3-turbo')
  const parakeetV3 = find('parakeet-tdt-0.6b-v3-int8')
  const mixed = ['zh', 'yue', 'ja', 'ko', 'th', 'id', 'ms', 'vi', 'tr', 'hi']
  const choices = [
    find('parakeet-unified-en-0.6b'),
    // Nano replaces only Parakeet v3; languages v3 lacks keep their own picks below.
    parakeetV3 && covers(parakeetV3) ? find('cohere-transcribe-2.0-nano') : undefined,
    parakeetV3,
    !gpu && languages.includes('ar') ? find('nemotron-3.5-asr-streaming-0.6b') : undefined,
    !languages.includes('ar') && languages.some((code) => mixed.includes(code))
      ? find('qwen3-asr-0.6b')
      : undefined,
    turbo
  ]
  return (
    choices.find((model) => model && covers(model)) ??
    candidates.find(covers) ??
    // Cohere leads the catalog, but is only suggested when it covers every language.
    candidates.find((model) => model.type !== 'cohere' && model.languages.includes(languages[0])) ??
    turbo
  )
}
