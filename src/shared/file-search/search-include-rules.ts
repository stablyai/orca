import { escapeRegex } from '../text/regex-escaping'
import { toRgIncludeGlobs } from './text-search-glob-patterns'

export type SearchIncludeRules = {
  /** Contents of an rg `--ignore-file` that ignores everything outside the include. */
  ignoreFile: string
  /** Negated include patterns, which stay `--glob` excludes. */
  excludeGlobs: string[]
  /** Every pattern is a file name pattern such as `*.ts`, which cannot reopen an ignored folder. */
  namesOnlyFiles: boolean
  /** Whether a root-relative `/`-separated file path is inside the include. */
  includes: (relativePath: string) => boolean
}

/**
 * Rules that keep an include inside .gitignore, or null when it has to stay plain `--glob` includes.
 * Why: an rg `--glob` include overrides .gitignore, so `src` would also search src/node_modules. An
 * ignore file ranks below .gitignore instead, but a .gitignore `!keep.log` then beats the include,
 * so callers must also drop results `includes` rejects.
 */
export function searchIncludeRules(includePattern: string): SearchIncludeRules | null {
  const globs = toRgIncludeGlobs(includePattern)
  const included = globs.filter((glob) => !glob.startsWith('!'))
  if (included.length === 0) {
    return null
  }
  const sources = included.map(globRegexSource)
  if (sources.includes(null)) {
    return null
  }
  const matcher = new RegExp(`^(?:${sources.join('|')})$`, 'su')
  return {
    ignoreFile: ['*', '!*/', ...included.map((glob) => `!${glob}`), ''].join('\n'),
    excludeGlobs: globs.filter((glob) => glob.startsWith('!')),
    namesOnlyFiles: included.every((glob) => /(?:^|\/)\*\.[^/]*(?:\/\*\*)?$/.test(glob)),
    includes: (relativePath) => matcher.test(relativePath)
  }
}

/** rg's glob syntax as a regex, or null for the parts left to rg (classes, nested braces, `**` beside text). */
function globRegexSource(glob: string): string | null {
  if (/[\r\n]/.test(glob)) {
    return null
  }
  const pattern = glob.replace(/^\//, '').replace(/\/\*\*$/, '/**/*')
  let source = ''
  let inBraces = false
  for (let index = 0; index < pattern.length; index += 1) {
    const ch = pattern[index]
    if (ch === '\\') {
      index += 1
      if (index === pattern.length) {
        return null
      }
      source += escapeRegex(pattern[index])
    } else if (ch === '*' && pattern[index + 1] === '*') {
      if (inBraces || pattern[index + 2] !== '/' || (index > 0 && pattern[index - 1] !== '/')) {
        return null
      }
      source += '(?:.*/)?'
      index += 2
    } else if (ch === '*') {
      source += '[^/]*'
    } else if (ch === '?') {
      source += '[^/]'
    } else if (ch === '{' && !inBraces) {
      inBraces = true
      source += '(?:'
    } else if (ch === '}' && inBraces) {
      inBraces = false
      source += ')'
    } else if (ch === ',' && inBraces) {
      source += '|'
    } else if ('[]{}'.includes(ch)) {
      return null
    } else {
      source += escapeRegex(ch)
    }
  }
  return inBraces ? null : source
}
