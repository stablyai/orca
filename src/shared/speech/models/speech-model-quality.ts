import { DICTATION_LANGUAGE_AUTO, spokenDictationLanguage } from './dictation-language'
import type { UiLanguage } from '../../i18n/ui-language'
import { SUPPORTED_UI_LOCALES } from '../../i18n/ui-locale'
import type { SpeechModelErrorRate, SpeechModelManifest } from '../speech-types'

/** 5 = Excellent, 4 = Very good, 3 = Good, 2 = Fair, 1 = Poor. */
type SpeechModelQualityTier = 1 | 2 | 3 | 4 | 5

export type SpeechModelQuality =
  | { kind: 'unsupported' }
  | { kind: 'unmeasured' }
  | { kind: 'rated'; tier: SpeechModelQualityTier; errorRate: SpeechModelErrorRate }

// Highest error % each tier allows, best tier first.
const TIER_CEILINGS: readonly (readonly [percent: number, tier: SpeechModelQualityTier])[] = [
  [3, 5],
  [6, 4],
  [10, 3],
  [20, 2]
]

function tierFor(percent: number): SpeechModelQualityTier {
  return TIER_CEILINGS.find(([ceiling]) => percent <= ceiling)?.[1] ?? 1
}

// System locales that name a language differently from the speech engines' codes.
const LOCALE_LANGUAGE_ALIASES: Readonly<Record<string, string>> = { nb: 'no', nn: 'no', fil: 'tl' }

function localeLanguage(locale: string | undefined): string | undefined {
  const language = locale?.split(/[-_]/)[0]?.toLowerCase()
  return (language && LOCALE_LANGUAGE_ALIASES[language]) || language || undefined
}

/** The language Orca's own text is in, when the user picked a built-in one. */
export function appSpeechLanguage(uiLanguage: UiLanguage | undefined): string | undefined {
  return localeLanguage(SUPPORTED_UI_LOCALES.find((locale) => locale === uiLanguage))
}

/**
 * The language ratings follow: the dictation language, or the system's when that is Auto-detect.
 * English is many systems' default, so there a built-in app language the user picked decides.
 */
export function speechModelRatingLanguage(
  dictationLanguage: string | undefined,
  systemLocale: string | undefined,
  uiLanguage?: UiLanguage
): string | undefined {
  if (dictationLanguage && dictationLanguage !== DICTATION_LANGUAGE_AUTO) {
    return spokenDictationLanguage(dictationLanguage)
  }
  const system = localeLanguage(systemLocale)
  if (system && system !== 'en') {
    return system
  }
  return appSpeechLanguage(uiLanguage) ?? system
}

/** The one language a language-specific model is told to expect: the first candidate it knows. */
export function expectedSpeechLanguage(
  model: Pick<SpeechModelManifest, 'languages'>,
  ...candidates: readonly (string | undefined)[]
): string {
  return (
    candidates.find((language) => language && model.languages.includes(language)) ??
    model.languages[0]
  )
}

export function speechModelQuality(
  model: Pick<SpeechModelManifest, 'languages' | 'errorRates'>,
  language: string
): SpeechModelQuality {
  if (!model.languages.includes(language)) {
    return { kind: 'unsupported' }
  }
  const errorRate = model.errorRates?.find((rate) => rate.language === language)
  return errorRate
    ? { kind: 'rated', tier: tierFor(errorRate.percent), errorRate }
    : { kind: 'unmeasured' }
}
