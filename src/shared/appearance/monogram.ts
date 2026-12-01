// Words that say nothing about which name this is, so they never supply a letter.
const FILLER_WORDS = new Set([
  'the',
  'a',
  'an',
  'of',
  'and',
  'js',
  'ts',
  'jsx',
  'tsx',
  'py',
  'rb',
  'rs',
  'io',
  'com',
  'org',
  'net',
  'dev',
  'git'
])

/** Splits a display name into the words a person would read it as. */
export function nameWords(displayName: string): string[] {
  const words = displayName
    // Split camelCase and letter/digit boundaries so `myApp2` reads as my / App / 2.
    .replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, '$1 $2')
    .replace(/(\p{L})(\p{N})|(\p{N})(\p{L})/gu, '$1$3 $2$4')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
  const meaningful = words.filter((word) => !FILLER_WORDS.has(word.toLowerCase()))
  // A name made only of filler (e.g. `dev`) still needs letters.
  return meaningful.length > 0 ? meaningful : words
}

export const isConsonant = (character: string): boolean =>
  /\p{L}/u.test(character) && !/[AEIOUY]/.test(character)
