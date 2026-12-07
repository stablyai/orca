import type { DictationTerm } from './dictation-dictionary'
import { createNearMissMatcher, type NearMissMatcher } from './dictation-near-miss'

// Symbols that belong to a name ("C#", "C++", "@orca") count as part of a word, so a term never doubles them.
const WORD_RE = /[\p{L}\p{M}\p{N}#+@$&]+/gu
// Spaces, or one joiner as in "on-change" or "stt-worker.ts": what may sit between the words of one term.
const JOINING_GAP_RE = /^(?:\s+|[-_./])$/u
// A term's own leading or trailing joiners, as in ".NET", taken along when the text already has them.
const EDGE_JOINERS_RE = /^([-_./]*)[\s\S]*?([-_./]*)$/u
// Scripts written without spaces, where a phrase can only be found inside a longer run of letters.
const UNSPACED_SCRIPT_RE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u
// Korean particles and copula endings, written onto the noun before them ("수파베이스를", "깃허브에서는").
const KOREAN_PARTICLES = new Set(
  '은 는 이 가 을 를 의 에 엔 에서 에선 에게 에게서 한테 께 께서 로 으로 로서 으로서 와 과 랑 이랑 하고 도 만 까지 부터 보다 처럼 만큼 마다 밖에 조차 마저 나 이나 라도 이라도 란 이란 요 야 이야 이다 입니다 이에요 예요 이고 인데 라고 이라고 라는 이라는'.split(
    ' '
  )
)
// Batchim-sensitive allomorphs: consonant-only (batchim > 0), non-ㄹ consonant-only, vowel-only, and vowel-or-ㄹ.
const CONSONANT_ONLY_PARTICLES = new Set(
  '은 이 을 과 이랑 이나 이라도 이란 이야 이에요 이라고 이라는'.split(' ')
)
const NON_RIEUL_CONSONANT_PARTICLES = new Set(['으로', '으로서'])
const VOWEL_ONLY_PARTICLES = new Set('는 가 를 와 랑 나 라도 란 야 예요 라고 라는'.split(' '))
const VOWEL_OR_RIEUL_PARTICLES = new Set(['로', '로서'])
// On 2-syllable stems, only core case/topic/locative 1-char particles strip safely; colloquial/disjunctive
// 1-char particles like "나" ("코로나") or "란" ("계란") collide too often with unrelated 3-syllable words.
const CORE_SHORT_STEM_PARTICLES = new Set('은 는 이 가 을 를 의 에 엔 로 와 과 도 만'.split(' '))
const HANGUL_SYLLABLE_START = 0xac00
const HANGUL_SYLLABLE_END = 0xd7a3
const HANGUL_RIEUL_JONGSEONG = 8
const KOREAN_PARTICLE_ENDS = new Set(
  [...KOREAN_PARTICLES].map((particle) => particle.charCodeAt(particle.length - 1))
)
const MAX_PARTICLE_LENGTH = Math.max(...[...KOREAN_PARTICLES].map((particle) => particle.length))
const MAX_WORDS_PER_TERM = 8

// "Use Audio Capture", "use-audio-capture" and "useAudioCapture" all key as "useaudiocapture".
function wordKey(text: string): string {
  return (text.normalize('NFKC').toLowerCase().match(WORD_RE) ?? []).join('')
}

type Spelling = { term: string; lead: string; trail: string }
// keyEnds: the last letter of each key, as a char code.
type Dictionary = { byKey: Map<string, Spelling>; longestKey: number; keyEnds: Set<number> }

function isHangulSyllable(code: number): boolean {
  return code >= HANGUL_SYLLABLE_START && code <= HANGUL_SYLLABLE_END
}

function particleMatchesStem(stemLastCharCode: number, particle: string): boolean {
  if (!isHangulSyllable(stemLastCharCode)) {
    return true
  }
  const jongseong = (stemLastCharCode - HANGUL_SYLLABLE_START) % 28
  if (CONSONANT_ONLY_PARTICLES.has(particle)) {
    return jongseong > 0
  }
  if (NON_RIEUL_CONSONANT_PARTICLES.has(particle)) {
    return jongseong > 0 && jongseong !== HANGUL_RIEUL_JONGSEONG
  }
  if (VOWEL_ONLY_PARTICLES.has(particle)) {
    return jongseong === 0
  }
  if (VOWEL_OR_RIEUL_PARTICLES.has(particle)) {
    return jongseong === 0 || jongseong === HANGUL_RIEUL_JONGSEONG
  }
  return true
}

// One Korean particle, or two written together ("에서는"), matching the preceding syllable's batchim.
function isKoreanParticles(
  text: string,
  stemLastCharCode: number,
  fullStemLength: number
): boolean {
  // Why Hangul stems only: a particle after a Latin stem ("AI랑") can't be the rest of a Korean word.
  const coreOnly = fullStemLength === 2 && isHangulSyllable(stemLastCharCode)
  const allowedOnStem = (particle: string): boolean =>
    !coreOnly || particle.length > 1 || CORE_SHORT_STEM_PARTICLES.has(particle)
  if (KOREAN_PARTICLES.has(text)) {
    return allowedOnStem(text) && particleMatchesStem(stemLastCharCode, text)
  }
  for (let n = 1; n < text.length && n <= MAX_PARTICLE_LENGTH; n++) {
    const first = text.slice(0, n)
    const second = text.slice(n)
    if (
      KOREAN_PARTICLES.has(first) &&
      KOREAN_PARTICLES.has(second) &&
      // "코로나는" is "코로나" + "는", not "코로" + "나" + "는".
      allowedOnStem(first) &&
      particleMatchesStem(stemLastCharCode, first) &&
      particleMatchesStem(first.charCodeAt(first.length - 1), second)
    ) {
      return true
    }
  }
  return false
}

// The term that prefix + key names once one or two Korean particles at the end of key are set aside, with
// those particles. The stem keeps at least two letters of key: one letter before a particle is too often
// just the start of another word ("고" in "고가", "바" in "자 바로").
function termBeforeParticles(
  dictionary: Dictionary,
  prefix: string,
  key: string
): { spelling: Spelling; particles: string } | null {
  if (!KOREAN_PARTICLE_ENDS.has(key.charCodeAt(key.length - 1))) {
    return null
  }
  const longestCut = Math.min(2 * MAX_PARTICLE_LENGTH, key.length - 2)
  // The stem is no longer than the longest key.
  for (
    let cut = Math.max(1, prefix.length + key.length - dictionary.longestKey);
    cut <= longestCut;
    cut++
  ) {
    const stemLastCharCode = key.charCodeAt(key.length - cut - 1)
    if (
      dictionary.keyEnds.has(stemLastCharCode) &&
      isKoreanParticles(key.slice(-cut), stemLastCharCode, prefix.length + key.length - cut)
    ) {
      const found = dictionary.byKey.get(prefix + key.slice(0, -cut))
      if (found) {
        return { spelling: found, particles: key.slice(-cut) }
      }
    }
  }
  return null
}

function spelling(term: string): Spelling {
  const [, lead = '', trail = ''] = EDGE_JOINERS_RE.exec(term) ?? []
  return { term, lead, trail }
}

/**
 * Rewrites words that key the same as a term (or its "heard as") to the term's spelling, then, in English
 * text (`languages` includes "en", or the text reads as English when they are unknown), single words that are
 * near misses of a long, uncommon term ("Superbase" for "Supabase"); null when there are no terms.
 */
export function createDictationDictionary(
  terms: readonly DictationTerm[] | undefined,
  languages?: readonly string[]
): ((text: string) => string) | null {
  const byKey = new Map<string, Spelling>()
  const unspacedAliases: [heardAs: string, term: string][] = []
  const add = (key: string, term: string): void => {
    if (key && !byKey.has(key)) {
      byKey.set(key, spelling(term))
    }
  }
  // A "heard as" is what the user asked for, so it beats another term spelled the same.
  for (const { term, heardAs } of terms ?? []) {
    if (heardAs && UNSPACED_SCRIPT_RE.test(heardAs)) {
      unspacedAliases.push([heardAs, term])
    } else if (heardAs) {
      add(wordKey(heardAs), term)
    }
  }
  // The repo name is a guess, not something the user typed, so it never takes a near miss.
  const typedTerms: [key: string, spelling: Spelling][] = []
  for (const { term, hint } of terms ?? []) {
    // A one-word repo name like "orca" would recase every "Orca"; only a name of several words joins.
    if (!hint || (term.match(WORD_RE)?.length ?? 0) > 1) {
      add(wordKey(term), term)
    }
    if (!hint) {
      typedTerms.push([wordKey(term), spelling(term)])
    }
  }
  if (byKey.size === 0 && unspacedAliases.length === 0) {
    return null
  }
  const nearMiss = createNearMissMatcher(typedTerms, languages)
  const keys = [...byKey.keys()]
  const dictionary: Dictionary = {
    byKey,
    longestKey: Math.max(0, ...keys.map((key) => key.length)),
    keyEnds: new Set(keys.map((key) => key.charCodeAt(key.length - 1)))
  }
  return (text) => {
    for (const [alias, term] of unspacedAliases) {
      text = text.split(alias).join(term)
    }
    return byKey.size > 0 ? replaceWordRuns(text, dictionary, nearMiss) : text
  }
}

// At each word, the longest run of joined words whose key is a term's becomes that term, keeping Korean
// particles written onto its last word; failing that, the word alone when it is a near miss of one.
function replaceWordRuns(
  text: string,
  dictionary: Dictionary,
  nearMiss: NearMissMatcher<Spelling> | null
): string {
  const words = [...text.matchAll(WORD_RE)].map((word) => ({
    from: word.index,
    to: word.index + word[0].length,
    key: wordKey(word[0])
  }))
  // joinsNext[i]: words i and i + 1 may belong to one term.
  const joinsNext = words.map(
    (word, i) => i + 1 < words.length && JOINING_GAP_RE.test(text.slice(word.to, words[i + 1].from))
  )
  const nearMisses = nearMiss?.(words.map((word) => word.key)) ?? null
  const { byKey, longestKey } = dictionary
  let out = ''
  let cursor = 0
  for (let start = 0; start < words.length;) {
    let key = ''
    let match: { end: number; spelling: Spelling; particles: string } | null = null
    for (let end = start; end < words.length && end - start < MAX_WORDS_PER_TERM; end++) {
      if (end > start && !joinsNext[end - 1]) {
        break
      }
      const prefix = key
      key += words[end].key
      const found = key.length <= longestKey && byKey.get(key)
      if (found) {
        match = { end, spelling: found, particles: '' }
      } else {
        const beforeParticles = termBeforeParticles(dictionary, prefix, words[end].key)
        if (beforeParticles) {
          match = { end, ...beforeParticles }
        }
      }
      if (key.length > longestKey) {
        break
      }
    }
    // Only a single word: in ordinary speech, words run together sound like terms ("is to" and "Istio").
    const nearMissOf = match ? undefined : nearMisses?.[start]
    if (nearMissOf) {
      match = { end: start, spelling: nearMissOf, particles: '' }
    }
    if (!match) {
      start++
      continue
    }
    const { term, lead, trail } = match.spelling
    const { particles } = match
    let from = words[start].from
    let to = words[match.end].to
    if (lead && from - lead.length >= cursor && text.slice(from - lead.length, from) === lead) {
      from -= lead.length
    }
    if (trail && !particles && text.startsWith(trail, to)) {
      to += trail.length
    }
    out += text.slice(cursor, from) + term + particles
    cursor = to
    start = match.end + 1
  }
  return out + text.slice(cursor)
}
