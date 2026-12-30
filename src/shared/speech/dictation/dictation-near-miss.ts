import { levenshtein } from '../../text/edit-distance'
import { createWordFilterLookup } from './dictation-word-filter'

// Shorter terms sit too close to ordinary words ("Vite" and "vote", "Hono" and "honey").
const MIN_TERM_KEY_LENGTH = 5
const LATIN_LETTERS_RE = /^[a-z]+$/

// Only a dictionary with a term to near-miss loads the word filter; until then nothing near-misses.
let isCommonWord: ((word: string) => boolean) | undefined
let commonWordsLoad: Promise<void> | undefined
function loadCommonWords(): void {
  commonWordsLoad ??= import('./dictation-english-words.js').then(
    ({ COMMON_ENGLISH_WORDS }) => {
      isCommonWord = createWordFilterLookup(COMMON_ENGLISH_WORDS)
    },
    () => {
      commonWordsLoad = undefined
    }
  )
}

/**
 * Roughly how a lowercase a-z key sounds: its consonants and where its vowels fall, after the spellings
 * English writes one sound several ways ("ph", "c", "x") and the "r" non-rhotic accents drop ("super" as "supa").
 */
function soundKey(key: string): string {
  return key
    .replace(/ph/g, 'f')
    .replace(/c(?=[eiy])/g, 's')
    .replace(/[cq]/g, 'k')
    .replace(/x/g, 'ks')
    .replace(/z/g, 's')
    .replace(/([aeiouy])r(?![aeiouy])/g, '$1')
    .replace(/[aeiouy]+/g, 'a')
    .replace(/(.)\1+/g, '$1')
}

type NearMissTerm<T> = { key: string; consonants: number; term: T }

/** For a text's word keys, the term each word is a near miss of, or null when none is or it may not be English. */
export type NearMissMatcher<T> = (keys: readonly string[]) => (T | undefined)[] | null

/**
 * Matches near misses of `terms` (by word key) in English text: text whose only language is English, or that
 * reads as English; null when no term is long enough or English isn't among the known `languages`.
 */
export function createNearMissMatcher<T>(
  terms: readonly (readonly [key: string, term: T])[],
  languages: readonly string[] | undefined
): NearMissMatcher<T> | null {
  if (languages && !languages.includes('en')) {
    return null
  }
  const bySound = new Map<string, NearMissTerm<T>[]>()
  for (const [key, term] of terms) {
    if (key.length >= MIN_TERM_KEY_LENGTH && LATIN_LETTERS_RE.test(key)) {
      const sound = soundKey(key)
      const consonants = sound.replaceAll('a', '').length
      const bucket = bySound.get(sound)
      const candidate = { key, consonants, term }
      if (bucket) {
        bucket.push(candidate)
      } else {
        bySound.set(sound, [candidate])
      }
    }
  }
  if (bySound.size === 0) {
    return null
  }
  loadCommonWords()
  const match = (key: string, isCommon: (word: string) => boolean): T | undefined => {
    // An ordinary word or name is never a misheard term.
    if (!LATIN_LETTERS_RE.test(key) || isCommon(key)) {
      return undefined
    }
    let best: { term: T; distance: number } | undefined
    for (const candidate of bySound.get(soundKey(key)) ?? []) {
      // A term that is itself a word ("Drizzle") is heard right, so what sounds like it is another word.
      if (isCommon(candidate.key)) {
        continue
      }
      // Sounding the same and spelled close ("Versal" for "Vercel"), with fewer edits than the consonants
      // that agree, since a term of few consonants ("Sonar") sounds like many words ("Sonner").
      const distance = levenshtein(key, candidate.key)
      const allowed = Math.min(
        Math.floor(Math.max(key.length, candidate.key.length) / 3),
        candidate.consonants - 1
      )
      if (distance <= allowed && (!best || distance < best.distance)) {
        best = { term: candidate.term, distance }
      }
    }
    return best?.term
  }
  return (keys) => {
    const lookup = isCommonWord
    if (!lookup) {
      return null
    }
    const common = new Map<string, boolean>()
    const isCommon = (key: string): boolean => {
      let found = common.get(key)
      if (found === undefined) {
        found = lookup(key)
        common.set(key, found)
      }
      return found
    }
    const seen = new Map<string, T | undefined>()
    const found = keys.map((key) => {
      if (!seen.has(key)) {
        seen.set(key, match(key, isCommon))
      }
      return seen.get(key)
    })
    if (!found.some(Boolean)) {
      return null
    }
    // A bilingual model ("zh-en") may have heard either language, so only an English-only one skips the check.
    if (languages?.every((language) => language === 'en')) {
      return found
    }
    // Short words ("I", "a") and the misheard words say little about the language; two thirds of the rest must
    // be English, since other languages share a few words with it ("den", "part").
    let rest = 0
    let english = 0
    for (let i = 0; i < keys.length; i++) {
      if (keys[i].length > 2 && !found[i]) {
        rest++
        if (isCommon(keys[i])) {
          english++
        }
      }
    }
    return rest > 0 && english * 3 >= rest * 2 ? found : null
  }
}
