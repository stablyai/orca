// Japanese and Chinese run on after a full-width terminator; any other sentence takes a space.
const RUNS_ON_AFTER = /[\u3002\uFF01\uFF1F]$/
const CJK_TEXT = /[\u3040-\u30FF\p{Script=Han}]/u
const ENDS_IN_CJK = /[\u3040-\u30FF\p{Script=Han}]$/u
const ENDS_IN_PUNCTUATION = /[\p{P}\p{S}]$/u
// Why: CJK closers and curly quotes only; ASCII ' " ) ] keep their space so an ASCII-quoted CJK value in English text isn't stopped.
const CLOSERS = new Set('”’」』）】》〉')

// Why: a loop, not /[…]+$/, which backtracks quadratically on a long closer run that isn't at the end.
function withoutTrailingClosers(text: string): string {
  let end = text.length
  while (end > 0 && CLOSERS.has(text[end - 1])) {
    end--
  }
  return text.slice(0, end)
}

// Why: a CJK sentence whose catalog value drops its final stop still ends there, so it gets 。, not a space.
/** What goes after a sentence when the next one is markup (a link), not a string joinSentences can join. */
export function sentenceSeparatorAfter(previous: string): string {
  const text = withoutTrailingClosers(previous)
  if (RUNS_ON_AFTER.test(text)) {
    return ''
  }
  // Why: a closer hides the stop only when CJK text ends inside it, so "…（/Users/张三/repo）" keeps its space.
  const endsInCjk = text === previous ? CJK_TEXT.test(text) : ENDS_IN_CJK.test(text)
  return endsInCjk && !ENDS_IN_PUNCTUATION.test(text) ? '。' : ' '
}

const SENTENCE_CLOSERS = new Set([...CLOSERS, '"', "'", ')', ']', '}'])

function withoutSentenceClosers(text: string): string {
  let end = text.length
  while (end > 0 && SENTENCE_CLOSERS.has(text[end - 1])) {
    end--
  }
  return text.slice(0, end)
}

/** Stop a caller appends to a sentence it styles apart from the next one: 。 after CJK text, "." otherwise. */
export function sentenceStop(sentence: string): string {
  if (ENDS_IN_PUNCTUATION.test(withoutSentenceClosers(sentence))) {
    return ''
  }
  return CJK_TEXT.test(sentence) ? '。' : '.'
}

/** Stop for text that ends a sentence built in code: none after CJK text, whose zh copy drops final stops; "." otherwise. */
export function finalSentenceStop(sentence: string): string {
  return ENDS_IN_PUNCTUATION.test(withoutSentenceClosers(sentence)) || CJK_TEXT.test(sentence)
    ? ''
    : '.'
}

/** The text ends in CJK text or a full-width stop, ignoring CJK and curly closers after it. */
export function endsInCjkText(text: string): boolean {
  const withoutClosers = withoutTrailingClosers(text)
  return RUNS_ON_AFTER.test(withoutClosers) || ENDS_IN_CJK.test(withoutClosers)
}

/** Use each preceding sentence’s language, not UI locale, so English fallback text keeps its space beside translations. */
export function joinSentences(sentences: readonly string[]): string {
  let joined = ''
  let previous: string | null = null
  for (const sentence of sentences) {
    if (sentence === '') {
      continue
    }
    joined += previous === null ? sentence : `${sentenceSeparatorAfter(previous)}${sentence}`
    previous = sentence
  }
  return joined
}
