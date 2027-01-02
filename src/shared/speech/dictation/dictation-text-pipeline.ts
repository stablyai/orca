import type { UiLanguage } from '../../i18n/ui-language'
import type { DictationTerm } from './dictation-dictionary'
import { createDictationDictionary } from './dictation-term-spelling'
import { engineDictationLanguage, spokenDictationLanguage } from '../models/dictation-language'
import { removeFillerWords } from './dictation-filler-words'
import type { SpeechModelManifest, VoiceSettings } from '../speech-types'

export type DictationTextSettings = Pick<
  VoiceSettings,
  'dictationLanguage' | 'removeFillerWords' | 'deepgramSmartFormat' | 'deepgramProfanityFilter'
> & {
  /** AI cleanup's correction cue, which filler removal leaves for cleanup to act on. */
  correctionWord?: string
  uiLanguage?: UiLanguage
}

type DictationTextModel = Pick<SpeechModelManifest, 'language' | 'dictationLanguages'>

/** The languages the dictated text is in: a single-language model's own, else the one the engine is told; undefined when unknown. */
function dictatedTextLanguages(
  model: DictationTextModel | undefined,
  setting: string | undefined
): string[] | undefined {
  if (!model) {
    return undefined
  }
  if (model.language !== 'multilingual') {
    // Bilingual models name both, as in 'zh-en'.
    return model.language.split('-')
  }
  // The Voice pane disables a setting the model ignores, so a stale one says nothing about what was spoken.
  const language = spokenDictationLanguage(engineDictationLanguage(model, setting))
  return language ? [language] : undefined
}

/** The passes dictated text goes through before anyone sees it, or null when every pass is off. */
export function createDictationTextPipeline(
  model: DictationTextModel | undefined,
  settings: Partial<DictationTextSettings> | undefined,
  terms?: readonly DictationTerm[],
  convert?: (text: string) => string
): ((text: string) => string) | null {
  const languages = dictatedTextLanguages(model, settings?.dictationLanguage)
  const dropFillers =
    settings?.removeFillerWords === false
      ? null
      : (text: string) => removeFillerWords(text, languages, settings?.correctionWord)
  // Match aliases in the same script as the transcript, keeping the user's spelling last.
  const dictionary = convert
    ? terms?.map((entry) => ({
        ...entry,
        term: convert(entry.term),
        heardAs: entry.heardAs && convert(entry.heardAs)
      }))
    : terms
  const spellTerms = createDictationDictionary(dictionary, languages)
  if (!dropFillers && !convert && !spellTerms) {
    return null
  }
  return (text) => {
    const words = dropFillers ? dropFillers(text) : text
    const converted = convert ? convert(words) : words
    return spellTerms ? spellTerms(converted) : converted
  }
}
