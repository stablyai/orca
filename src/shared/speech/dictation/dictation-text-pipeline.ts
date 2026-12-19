import type { DictationTerm } from './dictation-dictionary'
import { createDictationDictionary } from './dictation-term-spelling'
import {
  DICTATION_LANGUAGE_AUTO,
  DICTATION_LANGUAGE_TRADITIONAL_CHINESE,
  engineDictationLanguage
} from '../models/dictation-language'
import { removeFillerWords } from './dictation-filler-words'
import type { TraditionalChineseConverter } from './dictation-traditional-chinese'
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
 * Converts to Taiwan Traditional, then applies the user's dictionary, so a term can fix a converted word
 * (heard as 檔案, written 文件). Null when the text stays as the model wrote it.
 */
export function createTraditionalChineseRespelling(
  model: DictationTextModel | undefined,
  settings: Partial<DictationTextSettings> | undefined,
  terms: readonly DictationTerm[] | undefined,
  toTraditional: TraditionalChineseConverter
): ((text: string) => string) | null {
  if (!dictationOutputsTraditionalChinese(model, settings)) {
    return null
  }
  // Entries written in Simplified still match: "heard as" reads converted text, and the term keeps its words.
  const traditionalTerms = terms?.map((entry) => ({
    ...entry,
    term: toTraditional.characters(entry.term),
    ...(entry.heardAs === undefined ? {} : { heardAs: toTraditional(entry.heardAs) })
  }))
  const spellTerms = createDictationDictionary(
    traditionalTerms,
    dictatedTextLanguages(model, settings?.dictationLanguage)
  )
  return spellTerms ? (text) => spellTerms(toTraditional(text)) : toTraditional
}

/**
 * The passes dictated text goes through before anyone sees it, or null when every pass is off.
 * `toTraditional` is the loaded converter, used when dictationOutputsTraditionalChinese says so.
 */
export function createDictationTextPipeline(
  model: DictationTextModel | undefined,
  settings: Partial<DictationTextSettings> | undefined,
  terms?: readonly DictationTerm[],
  toTraditional?: TraditionalChineseConverter
): ((text: string) => string) | null {
  const languages = dictatedTextLanguages(model, settings?.dictationLanguage)
  const dropFillers =
    settings?.removeFillerWords === false
      ? null
      : (text: string) => removeFillerWords(text, languages, settings?.correctionWord)
  // Fillers first: they read what the model wrote, and the Chinese ones are the same in both scripts.
  // Terms after fillers, so a filler removed at a sentence start can't recapitalize a lowercase term like "pnpm".
  const spell =
    (toTraditional && createTraditionalChineseRespelling(model, settings, terms, toTraditional)) ??
    createDictationDictionary(terms, languages)
  const passes = [dropFillers, spell].filter((pass) => pass !== null)
  return passes.length === 0
    ? null
    : (text) => passes.reduce((current, pass) => pass(current), text)
}
