// Latin letters, ligatures and fullwidth ASCII, each with the combining marks after it: the text NFKD
// can fold to ASCII letters. An ASCII letter joins a run only when marks follow it (e + U+0301).
// Why: fullwidth slash and backslash (U+FF0F, U+FF3C) stay unfolded so they never become separators.
const LATIN_FOLDABLE_RUN =
  /(?:(?:[\u00a0-\u02ff\u1e00-\u1eff\ufb00-\ufb06\uff01-\uff0e\uff10-\uff3b\uff3d-\uff5e]|[A-Za-z](?=[\u0300-\u036f]))[\u0300-\u036f]*)+/g
const LATIN_COMBINING_MARKS = /[\u0300-\u036f]+/g
// Letters NFKD keeps whole, spelled as their languages write them in ASCII.
const UNSPLIT_LATIN_LETTERS: Readonly<Record<string, string>> = {
  ß: 'ss',
  ẞ: 'SS',
  Æ: 'AE',
  æ: 'ae',
  Ð: 'D',
  ð: 'd',
  Đ: 'D',
  đ: 'd',
  Ħ: 'H',
  ħ: 'h',
  ı: 'i',
  Ł: 'L',
  ł: 'l',
  Ø: 'O',
  ø: 'o',
  Œ: 'OE',
  œ: 'oe',
  Þ: 'TH',
  þ: 'th'
}
const UNSPLIT_LATIN_LETTER = new RegExp(`[${Object.keys(UNSPLIT_LATIN_LETTERS).join('')}]`, 'g')

function foldLatinRun(run: string): string {
  // Why: NFKD reorders a long mixed mark run in quadratic time; stripping marks first keeps it linear.
  return run
    .replace(LATIN_COMBINING_MARKS, '')
    .normalize('NFKD')
    .replace(LATIN_COMBINING_MARKS, '')
    .replace(UNSPLIT_LATIN_LETTER, (letter) => UNSPLIT_LATIN_LETTERS[letter])
}

/** Folds accented Latin letters for an ASCII name (é → e, ß → ss, ﬁ → fi, Ａ → A). Other scripts keep
 *  their letters and the combining marks after them (и + U+0306 stays), so ASCII callers filter after. */
export function foldLatinAccents(input: string): string {
  // Why: only Latin runs are normalized, each distinct one once, so a long pasted prompt stays one scan.
  const folded = new Map<string, string>()
  return input.replace(LATIN_FOLDABLE_RUN, (run) => {
    let result = folded.get(run)
    if (result === undefined) {
      result = foldLatinRun(run)
      folded.set(run, result)
    }
    return result
  })
}
