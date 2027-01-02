import { escapeRegex } from '../../text/regex-escaping'
import type { DictationTerm } from './dictation-dictionary'
import { createNearMissMatcher, type NearMissMatcher } from './dictation-near-miss'

// Symbols that belong to a name ("C#", "C++", "@orca") count as part of a word, so a term never doubles them.
const WORD_RE = /[\p{L}\p{M}\p{N}#+@$&]+/gu
// Spaces, or one joiner as in "on-change" or "stt-worker.ts": what may sit between the words of one term.
const JOINING_GAP_RE = /^(?:\s*|[-_./])$/u
// A term's own leading or trailing joiners, as in ".NET", taken along when the text already has them.
const EDGE_JOINERS_RE = /^([-_./]*)[\s\S]*?([-_./]*)$/u
// Scripts written without spaces, where a phrase can only be found inside a longer run of letters.
const UNSPACED_SCRIPT_RE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u
// The words of a text: WORD_RE's, also cut where one of those scripts touches another, as speech engines write no
// space there; one term may still span the cut. Marks and length signs (Lm) stay with the letter before them.
const TEXT_WORD_RE = new RegExp(
  String.raw`(?:${UNSPACED_SCRIPT_RE.source}[\p{M}\p{Lm}]*)+|${WORD_RE.source}?(?=${UNSPACED_SCRIPT_RE.source})|${WORD_RE.source}`,
  'gu'
)
// Korean particles and copula endings, written onto the noun before them ("수파베이스를", "깃허브에서는").
const KOREAN_PARTICLES = new Set(
  '은 는 이 가 을 를 의 에 엔 에서 에선 에게 에게서 한테 께 께서 로 으로 로서 으로서 와 과 랑 이랑 하고 도 만 까지 부터 보다 처럼 만큼 마다 밖에 조차 마저 나 이나 라도 이라도 란 이란 요 야 이야 이다 입니다 이에요 예요 이고 인데 라고 이라고 라는 이라는'.split(
    ' '
  )
)
// Particles that only follow a syllable with, or only one without, a final consonant: "두바이" is not "두바" + "이".
const PARTICLES_AFTER_CONSONANT = new Set(
  '은 이 을 과 이랑 이나 이라도 이란 이야 이라고 이라는'.split(' ')
)
const PARTICLES_AFTER_VOWEL = new Set('는 가 를 와 랑 나 라도 란 야 라고 라는'.split(' '))
// Words that read as a shorter noun and a fitting particle ("코로" + "나").
const WORDS_ENDING_LIKE_PARTICLES =
  '코로나 바나나 하바나 사우나 아레나 마리나 베로나 아테나 카타나 그라파나 솔라나 오키나와 나고야 히말라야 오메가 아보카도 콜로라도 엘도라도 테헤란 아폴로'.split(
    ' '
  )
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
// keyStarts: every beginning of each key, itself included; keyEnds: the last letter of each, as a char code.
type Dictionary = {
  byKey: Map<string, Spelling>
  longestKey: number
  keyStarts: Set<string>
  keyEnds: Set<number>
}
type Match = { end: number; spelling: Spelling; particles: string }
type Range = { from: number; to: number }

// Whether `particle` can be written onto `stem`; anything can follow a stem that ends in no Hangul syllable.
function particleFits(stem: string, particle: string): boolean {
  const syllable = stem.charCodeAt(stem.length - 1) - 0xac00
  if (syllable < 0 || syllable >= 11_172) {
    return true
  }
  const endsInVowel = syllable % 28 === 0
  return !(endsInVowel ? PARTICLES_AFTER_CONSONANT : PARTICLES_AFTER_VOWEL).has(particle)
}

function startsWithLongerWord(key: string, stemLength: number): boolean {
  return WORDS_ENDING_LIKE_PARTICLES.some(
    (word) => word.length > stemLength && key.startsWith(word)
  )
}

// One Korean particle that fits the stem, or two written together ("에서는").
function isKoreanParticles(stem: string, text: string): boolean {
  if (KOREAN_PARTICLES.has(text) && particleFits(stem, text)) {
    return true
  }
  for (let n = 1; n < text.length && n <= MAX_PARTICLE_LENGTH; n++) {
    const first = text.slice(0, n)
    const second = text.slice(n)
    if (
      KOREAN_PARTICLES.has(first) &&
      KOREAN_PARTICLES.has(second) &&
      particleFits(stem, first) &&
      particleFits(first, second)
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
    if (
      dictionary.keyEnds.has(key.charCodeAt(key.length - cut - 1)) &&
      isKoreanParticles(key.slice(0, -cut), key.slice(-cut))
    ) {
      const found = dictionary.byKey.get(prefix + key.slice(0, -cut))
      if (found && !startsWithLongerWord(key, key.length - cut)) {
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
  const unspacedAliases = new Map<string, string>()
  const add = (key: string, term: string): void => {
    if (key && !byKey.has(key)) {
      byKey.set(key, spelling(term))
    }
  }
  // A "heard as" is what the user asked for, so it beats another term spelled the same.
  for (const { term, heardAs } of terms ?? []) {
    if (heardAs && UNSPACED_SCRIPT_RE.test(heardAs)) {
      if (!unspacedAliases.has(heardAs)) {
        unspacedAliases.set(heardAs, term)
      }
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
  if (byKey.size === 0 && unspacedAliases.size === 0) {
    return null
  }
  // Longest first: a short alias can be the start of a longer one ("ギット" in "ギットハブ").
  const unspacedAliasRe = new RegExp(
    [...unspacedAliases.keys()]
      .sort((a, b) => b.length - a.length)
      .map(escapeRegex)
      .join('|'),
    'g'
  )
  const nearMiss = createNearMissMatcher(typedTerms, languages)
  const keys = [...byKey.keys()]
  const keyStarts = new Set<string>()
  for (const key of keys) {
    for (let length = 1; length <= key.length; length++) {
      keyStarts.add(key.slice(0, length))
    }
  }
  const dictionary: Dictionary = {
    byKey,
    longestKey: Math.max(0, ...keys.map((key) => key.length)),
    keyStarts,
    keyEnds: new Set(keys.map((key) => key.charCodeAt(key.length - 1)))
  }
  return (text) => {
    const resolved: Range[] = []
    if (unspacedAliases.size > 0) {
      let growth = 0
      text = text.replace(unspacedAliasRe, (alias, offset: number) => {
        const term = unspacedAliases.get(alias) ?? alias
        const from = offset + growth
        resolved.push({ from, to: from + term.length })
        growth += term.length - alias.length
        return term
      })
    }
    return byKey.size > 0 ? replaceWordRuns(text, resolved, dictionary, nearMiss) : text
  }
}

// At each word, the longest run of joined words whose key is a term's becomes that term, keeping Korean
// particles written onto its last word; failing that, the word alone when it is a near miss of one.
// `resolved` is where "heard as" entries already put their terms, in order.
function replaceWordRuns(
  text: string,
  resolved: readonly Range[],
  dictionary: Dictionary,
  nearMiss: NearMissMatcher<Spelling> | null
): string {
  const words = [...text.matchAll(TEXT_WORD_RE)].map((word) => ({
    from: word.index,
    to: word.index + word[0].length,
    key: wordKey(word[0])
  }))
  // joinsNext[i]: words i and i + 1 may belong to one term.
  const joinsNext = words.map(
    (word, i) => i + 1 < words.length && JOINING_GAP_RE.test(text.slice(word.to, words[i + 1].from))
  )
  const nearMisses = nearMiss?.(words.map((word) => word.key)) ?? null
  const { byKey, keyStarts } = dictionary
  const touchesNext = (i: number): boolean => words[i]?.to === words[i + 1]?.from
  let nextResolved = 0
  // A resolved term stays as it is. It can still be part of a longer term, but not one cut out of a run of letters.
  const keepResolved = (start: number, found: Match): Match | null => {
    const { from } = words[start]
    const { to } = words[found.end]
    const range = resolved[nextResolved]
    if (!range || range.from >= to) {
      return found
    }
    if (range.from <= from && to <= range.to) {
      const spelling = { term: text.slice(from, to), lead: '', trail: '' }
      return { end: found.end, spelling, particles: '' }
    }
    return touchesNext(start - 1) || touchesNext(found.end) ? null : found
  }
  let out = ''
  let cursor = 0
  for (let start = 0; start < words.length;) {
    while (resolved[nextResolved]?.to <= words[start].from) {
      nextResolved++
    }
    let key = ''
    // The part of key before the current run of touching letters; particles are read from that run as a whole.
    let prefix = ''
    let match: Match | null = null
    // Only a gap starts another word for the limit; a cut between scripts does not.
    for (
      let end = start, wordCount = 1;
      end < words.length && wordCount <= MAX_WORDS_PER_TERM;
      end++
    ) {
      if (end > start && !joinsNext[end - 1]) {
        break
      }
      if (end > start && !touchesNext(end - 1)) {
        prefix = key
      }
      key += words[end].key
      const found = byKey.get(key)
      if (found) {
        match = keepResolved(start, { end, spelling: found, particles: '' }) ?? match
      } else {
        const beforeParticles = termBeforeParticles(dictionary, prefix, key.slice(prefix.length))
        if (beforeParticles) {
          match = keepResolved(start, { end, ...beforeParticles }) ?? match
        }
      }
      if (!keyStarts.has(key)) {
        break
      }
      if (!touchesNext(end)) {
        wordCount++
      }
    }
    // Only a single word: in ordinary speech, words run together sound like terms ("is to" and "Istio").
    const nearMissOf = match ? undefined : nearMisses?.[start]
    if (nearMissOf) {
      match = keepResolved(start, { end: start, spelling: nearMissOf, particles: '' })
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
