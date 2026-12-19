import type { DictationTerm } from './dictation-dictionary'
import { createDictationDictionary } from './dictation-term-spelling'
import {
  DICTATION_LANGUAGE_AUTO,
  DICTATION_LANGUAGE_TRADITIONAL_CHINESE,
  engineDictationLanguage
} from '../models/dictation-language'
import { removeFillerWords } from './dictation-filler-words'
import type { SpeechModelManifest, VoiceSettings } from '../speech-types'

export type DictationTextSettings = Pick<
  VoiceSettings,
  'dictationLanguage' | 'removeFillerWords'
> & {
  /** AI cleanup's correction cue, which filler removal leaves for cleanup to act on. */
  correctionWord?: string
  /** The resolved app locale, such as 'zh-Hant'; Auto-detect writes Chinese the way it reads. */
  uiLocale?: string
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
  const language = engineDictationLanguage(model, setting)
  return language ? [language] : undefined
}

/** Whether dictated Chinese comes out in Taiwan Traditional: chosen outright, or by Auto-detect in a Traditional Chinese app. */
export function dictationOutputsTraditionalChinese(
  model: DictationTextModel | undefined,
  settings: Partial<DictationTextSettings> | undefined
): boolean {
  const setting = settings?.dictationLanguage || DICTATION_LANGUAGE_AUTO
  const wantsTraditional =
    setting === DICTATION_LANGUAGE_TRADITIONAL_CHINESE ||
    (setting === DICTATION_LANGUAGE_AUTO && settings?.uiLocale === 'zh-Hant')
  const languages = dictatedTextLanguages(model, setting)
  return wantsTraditional && (!languages || languages.includes('zh'))
}

/**
 * The passes dictated text goes through before anyone sees it, or null when every pass is off.
 * `toTraditional` is the loaded converter, used when dictationOutputsTraditionalChinese says so.
 */
export function createDictationTextPipeline(
  model: DictationTextModel | undefined,
  settings: Partial<DictationTextSettings> | undefined,
  terms?: readonly DictationTerm[],
  toTraditional?: (text: string) => string
): ((text: string) => string) | null {
  const languages = dictatedTextLanguages(model, settings?.dictationLanguage)
  const dropFillers =
    settings?.removeFillerWords === false
      ? null
      : (text: string) => removeFillerWords(text, languages, settings?.correctionWord)
  const spellTerms = createDictationDictionary(terms, languages)
  const convert =
    toTraditional && dictationOutputsTraditionalChinese(model, settings) ? toTraditional : null
  // Terms after fillers, so a filler removed at a sentence start can't recapitalize a lowercase term like "pnpm".
  // Conversion last, so every pass before it reads what the model wrote.
  const passes = [dropFillers, spellTerms, convert].filter((pass) => pass !== null)
  return passes.length === 0
    ? null
    : (text) => passes.reduce((current, pass) => pass(current), text)
}
