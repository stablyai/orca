import type { i18n as I18nInstance } from 'i18next'

// Both-form particles as the catalog writes them: [after a final consonant, after a vowel].
const PARTICLE_FORMS: Readonly<Record<string, readonly [string, string]>> = {
  '은(는)': ['은', '는'],
  '이(가)': ['이', '가'],
  '을(를)': ['을', '를'],
  '과(와)': ['과', '와'],
  '와(과)': ['과', '와'],
  '(으)': ['으', ''],
  '(이)': ['이', '']
}

// A particle right after a placeholder; closing quotes or tags may sit between them.
const PARTICLE_AFTER_PLACEHOLDER =
  /\{\{\s*(\w+)\s*\}\}(?:["'`”’]|<\/\w+>)*(은\(는\)|이\(가\)|을\(를\)|과\(와\)|와\(과\)|\(으\)(?=로)|\(이\)(?=라))/g

const FIRST_SYLLABLE = 0xac00
const LAST_SYLLABLE = 0xd7a3
const RIEUL = 8

/** 0 for a word ending in a vowel; null unless it ends in a Hangul syllable, since only those show their sound. */
function finalConsonant(value: unknown): number | null {
  if (typeof value !== 'string') {
    return null
  }
  // macOS can hand out file names as decomposed jamo, at most three per syllable.
  const ending = value
    .replace(/["'`”’]+$/, '')
    .slice(-3)
    .normalize('NFC')
  const code = ending.charCodeAt(ending.length - 1)
  return code >= FIRST_SYLLABLE && code <= LAST_SYLLABLE ? (code - FIRST_SYLLABLE) % 28 : null
}

/** Keeps the particle that fits the value before it, like 은 in `{{name}}은(는)`. Reads the template, never the values' own text. */
function selectKoreanParticles(template: string, values: unknown): string {
  // Every both-form particle has a parenthesis, and most strings have none.
  if (!template.includes('(')) {
    return template
  }
  return template.replace(PARTICLE_AFTER_PLACEHOLDER, (match, name: string, written: string) => {
    // i18next tolerates data that is not an object, so reading it must not throw.
    const value = typeof values === 'object' && values ? Reflect.get(values, name) : undefined
    const final = finalConsonant(value)
    if (final === null) {
      return match
    }
    const [afterConsonant, afterVowel] = PARTICLE_FORMS[written]
    const takesVowelForm = final === 0 || (final === RIEUL && written === '(으)')
    return match.slice(0, -written.length) + (takesVowelForm ? afterVowel : afterConsonant)
  })
}

/** Wraps interpolation, the one step that translate() and <Trans> share. */
export function installKoreanParticles(i18n: I18nInstance): void {
  const { interpolator } = i18n.services
  const interpolate = interpolator.interpolate.bind(interpolator)
  interpolator.interpolate = (text, values, lng, options) =>
    interpolate(lng === 'ko' ? selectKoreanParticles(text, values) : text, values, lng, options)
}
