// Japanese and Chinese run on after a full-width terminator; any other sentence takes a space.
const RUNS_ON_AFTER = /[\u3002\uFF01\uFF1F]$/
const CJK_TEXT = /[\u3040-\u30FF\u3400-\u9FFF\uF900-\uFAFF]/u
const CJK_CHARACTERS = /[\u3040-\u30FF\u3400-\u9FFF\uF900-\uFAFF]/gu
const LETTERS = /\p{L}/gu
const STARTS_WITH_CJK = /^[^\p{L}]*[\u3040-\u30FF\u3400-\u9FFF\uF900-\uFAFF]/u
const CJK_SENTENCE_MARKS = /[\u3002\uFF0C\uFF0E\uFF01\uFF1F\uFF1A\uFF1B]/u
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

// Why: CJK sentences often end in Latin names ("无法启动 Claude"), while English sentences often name CJK
// text ("Open 项目 folder"); a CJK start, end or stop decides, else CJK characters must outcount half the Latin letters.
function isCjkSentence(text: string): boolean {
  if (
    STARTS_WITH_CJK.test(text) ||
    CJK_TEXT.test(text.slice(-1)) ||
    CJK_SENTENCE_MARKS.test(text)
  ) {
    return true
  }
  const cjk = text.match(CJK_CHARACTERS)?.length ?? 0
  return cjk > 0 && cjk * 2 > (text.match(LETTERS)?.length ?? 0) - cjk
}

// Why: a CJK sentence whose catalog value drops its final stop still ends there, so it gets 。, not a space.
/** What goes after a sentence when the next one is markup (a link), not a string joinSentences can join. */
export function sentenceSeparatorAfter(previous: string): string {
  const text = withoutTrailingClosers(previous)
  if (RUNS_ON_AFTER.test(text)) {
    return ''
  }
  // Why: a closer hides the stop only when the sentence does not end in punctuation, e.g. "…（/Users/张三/repo）" keeps its space.
  return isCjkSentence(text) && !ENDS_IN_PUNCTUATION.test(text) ? '。' : ' '
}

/** Stop a caller appends to a sentence it styles apart from the next one: 。 after CJK text, "." otherwise. */
export function sentenceStop(sentence: string): string {
  if (ENDS_IN_PUNCTUATION.test(sentence)) {
    return ''
  }
  return CJK_TEXT.test(sentence) ? '。' : '.'
}

/** Stop for text that ends a sentence built in code: none after CJK text, whose zh copy drops final stops; "." otherwise. */
export function finalSentenceStop(sentence: string): string {
  return ENDS_IN_PUNCTUATION.test(sentence) || CJK_TEXT.test(sentence) ? '' : '.'
}

/** The text ends in CJK text or a full-width stop, ignoring CJK and curly closers after it. */
export function endsInCjkText(text: string): boolean {
  const withoutClosers = withoutTrailingClosers(text)
  return RUNS_ON_AFTER.test(withoutClosers) || CJK_TEXT.test(withoutClosers.slice(-1))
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
