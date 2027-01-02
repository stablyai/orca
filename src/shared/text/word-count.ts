const UNSPACED_LETTER = String.raw`\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\u30FC`
const HAS_UNSPACED_LETTER = new RegExp(`[${UNSPACED_LETTER}]`, 'u')
const UNSPACED_LETTER_OR_WORD = new RegExp(
  // Half-width voicing marks (U+FF9E, U+FF9F) are not \p{M}, but belong to their kana.
  String.raw`[${UNSPACED_LETTER}][\p{M}\uff9e\uff9f]*|(?:(?![${UNSPACED_LETTER}])[\p{L}\p{N}]\p{M}*)+`,
  'gu'
)

/** Words in a text. Chinese and Japanese put no spaces between words, so each letter counts as one, as in a word processor. */
export function countWords(text: string): number {
  let count = 0
  for (const part of text.split(/\s+/)) {
    if (part) {
      count += HAS_UNSPACED_LETTER.test(part)
        ? (part.match(UNSPACED_LETTER_OR_WORD)?.length ?? 0)
        : 1
    }
  }
  return count
}
