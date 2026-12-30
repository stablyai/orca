// Start with the literal stars so Hermes skips non-glob text quickly.
export const GLOB_DOUBLE_STAR_PATTERN = String.raw`\*\*(?<=[/\\]\*\*)(?=[/\\]|\.\w)`

// A rejected match can end at the opening quote of the next glob.
const QUOTED_PATH =
  /(["'])!?((?! )(?=(?:[^\s"'*]| )*\*)[\p{L}\p{M}\p{N}_.,{}@~$/?*[\] -]+)(?<! )(?=\1)/gu

// Protect the entire pattern, including single wildcards and names like __tests__.
export function replaceQuotedGlobs(text: string, hold: (glob: string) => string): string {
  if (!text.includes('*') || !(text.includes('"') || text.includes("'"))) {
    return text
  }
  let lastGlobEnd = -1
  return text.replace(QUOTED_PATH, (whole: string, quote: string, path: string, at: number) => {
    if (at === lastGlobEnd) {
      return whole
    }
    // With spaces, two apostrophes or prose with *emphasis* can look like one quoted path.
    if (
      path.includes(' ') &&
      (/[\p{L}\p{N}]/u.test(text[at - 1] ?? '') ||
        /(?:^| )(?:[*_]+[^\s*_/.]|(?=[*_])\S*[^\s*_/][*_]+(?: |$))/.test(path))
    ) {
      return whole
    }
    // In **".ts"**/**".tsx"** the middle quotes belong to different labels.
    if (at > 0 && /^(?:[*_].*[*_]$|\*{1,2}\.)/.test(path) && !/[\s,=+[]/.test(text[at - 1])) {
      const open = text.lastIndexOf(quote, at - 1)
      if (
        open > lastGlobEnd &&
        (text[at - 1] !== '(' || /[*_]/.test(text[open - 1])) &&
        (open === 0 || /[\s*_([{]/.test(text[open - 1])) &&
        !/^[\s,)\]}]|^:$/.test(text.slice(open + 1, at))
      ) {
        return whole
      }
    }
    // Double stars must be a path component, not bold like "**/bin**".
    if (/[^/]\*\*|\*\*(?!\/|$|\.[\p{L}\p{N}_])/u.test(path)) {
      return whole
    }
    if (
      !/(?:^|\/)\*{1,2}\/.|\/\*{1,2}$|(?:^|\/)\*{1,2}\.[\p{L}\p{M}\p{N}_.,{}-]+$|(?:^|\/)\*\.(?:[\p{L}\p{M}\p{N}_ -]+\.)*\*$/u.test(
        path
      )
    ) {
      return whole
    }
    lastGlobEnd = at + whole.length
    return hold(whole)
  })
}

// Preserve UTF-16 offsets so the parser can read the original text and link labels.
export function maskQuotedGlobMarks(text: string): string {
  return replaceQuotedGlobs(text, (glob) => glob.replace(/[*_]/g, 'x'))
}
