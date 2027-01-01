import { escapeGlobPath } from '../quick-open/quick-open-filter'

/** Trims whitespace but keeps an escaped trailing space, since a dangling `\` makes rg reject the glob. */
function trimSearchGlobPattern(pattern: string): string {
  let end = pattern.length
  while (end > 0 && /\s/.test(pattern[end - 1])) {
    let backslashes = 0
    while (pattern[end - 2 - backslashes] === '\\') {
      backslashes += 1
    }
    if (pattern[end - 1] === ' ' && backslashes % 2 === 1) {
      break
    }
    end -= 1
  }
  return pattern.slice(0, end).trimStart()
}

/** Keeps grouped and escaped commas inside globs so search engines receive complete patterns. */
export function splitSearchGlobPatterns(patterns: string, engine: 'rg' | 'git' = 'rg'): string[] {
  const out: string[] = []
  let current = ''
  let escaping = false
  let braceDepth = 0
  let characterClassContentStart = -1
  let posixClassStart = -1
  for (let index = 0; index < patterns.length; index += 1) {
    const ch = patterns[index]
    if (escaping) {
      current += `\\${ch}`
      escaping = false
      continue
    }
    // Ripgrep treats backslashes literally inside classes; Git uses them as escapes.
    if (ch === '\\' && (characterClassContentStart === -1 || engine === 'git')) {
      escaping = true
      continue
    }
    if (characterClassContentStart !== -1) {
      // A leading ']' (also after negation) is a member, not the end of the class.
      if (posixClassStart !== -1) {
        if (ch === ']') {
          // An incomplete POSIX opener can just be literal '[' and ':' members.
          if (patterns[index - 1] !== ':' || index <= posixClassStart + 3) {
            characterClassContentStart = -1
          }
          posixClassStart = -1
        }
      } else if (engine === 'git' && ch === '[' && patterns[index + 1] === ':') {
        posixClassStart = index
      } else if (ch === ']' && index > characterClassContentStart) {
        characterClassContentStart = -1
      }
    } else if (ch === '[') {
      const next = patterns[index + 1]
      characterClassContentStart = index + (next === '!' || next === '^' ? 2 : 1)
    } else if (ch === '{') {
      braceDepth += 1
    } else if (ch === '}') {
      braceDepth = Math.max(0, braceDepth - 1)
    }
    if (ch === ',' && braceDepth === 0 && characterClassContentStart === -1) {
      const trimmed = trimSearchGlobPattern(current)
      if (trimmed) {
        out.push(trimmed)
      }
      current = ''
      continue
    }
    current += ch
  }
  if (escaping) {
    current += '\\'
  }
  const trimmed = trimSearchGlobPattern(current)
  if (trimmed) {
    out.push(trimmed)
  }
  return out
}

/** Expands a glob so a folder name also selects what is under it; a trailing `/` keeps only the descendants. */
function expandSearchGlob(glob: string): string[] {
  const trimmed = glob.replace(/\/+$/, '')
  if (!trimmed) {
    return []
  }
  const pattern = trimmed.includes('/') ? trimmed : `**/${trimmed}`
  return trimmed === glob ? [pattern, `${pattern}/**`] : [`${pattern}/**`]
}

function isSearchRootGlob(glob: string): boolean {
  return /^(?:\.\/+)*\.(?:\/+)?$/.test(glob)
}

export function normalizeRootSearchInclude(includePattern?: string): string | undefined {
  if (!includePattern) {
    return includePattern
  }
  const [first, ...rest] = splitSearchGlobPatterns(includePattern)
  // A positive root glob would override ignore rules.
  return first && isSearchRootGlob(first) && rest.every((glob) => glob.startsWith('!'))
    ? rest.join(',') || undefined
    : includePattern
}

// Why: `./src` names the top-level `src`; rg reads globs as gitignore lines, where that is `/src` and `./src` matches nothing.
function rootDotSlashGlob(glob: string): string {
  const negation = glob.startsWith('!') ? '!' : ''
  const rest = glob.slice(negation.length)
  const rooted = rest.replace(/^(?:\.\/+)+/, '')
  return rooted === rest || !rooted ? glob : `${negation}/${rooted}`
}

// rg matches bytes. A typed name may be composed (NFC) and the folder on disk decomposed (NFD).
export function unicodeSearchSpellings(value: string, kind: 'folder' | 'glob'): string[] {
  const normalize = (form: 'NFC' | 'NFD'): string => {
    if (kind === 'folder' || !value.includes('[')) {
      return value.normalize(form)
    }
    // Escaped brackets are literal. Keep class members intact, including a leading ']' after negation.
    return value.replace(/(?:\\.|[^\\[])+|\[[!^]?\]?[^\]]*\]?/gsu, (part) =>
      part.startsWith('[') ? part : part.normalize(form)
    )
  }
  return [...new Set([value, normalize('NFC'), normalize('NFD')])]
}

function withUnicodeSpellings(globs: string[]): string[] {
  return globs.flatMap((glob) => unicodeSearchSpellings(glob, 'glob'))
}

/** rg rejects a class whose range runs backwards, as `t-i` does in `[post-id]`. */
function hasBackwardsRange(glob: string): boolean {
  return [...glob.matchAll(/\\.|\[[!^]?([^\]]+)\]/gs)].some(([, members = '']) =>
    [...members.matchAll(/(.)-(.)/gsu)].some(
      ([, first, last]) => (first.codePointAt(0) ?? 0) > (last.codePointAt(0) ?? 0)
    )
  )
}

// Why: `[slug]` in a typed path is a route folder far more often than a character class, so it selects both.
function withLiteralBrackets(globs: string[]): string[] {
  return globs.flatMap((glob) => {
    const literal = glob.replace(/\\.|\[[^\]]*\]?|\]/gs, (part) =>
      part.startsWith('\\') ? part : escapeGlobPath(part)
    )
    return literal === glob ? [glob] : hasBackwardsRange(glob) ? [literal] : [glob, literal]
  })
}

export function toRgExcludeGlobs(excludePattern: string, withDescendants = false): string[] {
  const globs = withLiteralBrackets(
    splitSearchGlobPatterns(excludePattern, 'rg').map(rootDotSlashGlob)
  )
  return withUnicodeSpellings(
    (withDescendants ? globs.flatMap(expandSearchGlob) : globs).map((glob) => `!${glob}`)
  )
}

export function toRgIncludeGlobs(includePattern: string, withDescendants = false): string[] {
  const patterns = withLiteralBrackets(
    splitSearchGlobPatterns(includePattern, 'rg').map(rootDotSlashGlob)
  )
  const globs = patterns.flatMap((pat) => {
    if (!pat.startsWith('!')) {
      return expandSearchGlob(pat)
    }
    return withDescendants ? expandSearchGlob(pat.slice(1)).map((glob) => `!${glob}`) : [pat]
  })
  // Why: an include that expands to nothing (e.g. `/`) must match nothing, not drop the filter, even beside a negation.
  if (patterns.some((pat) => !pat.startsWith('!')) && globs.every((glob) => glob.startsWith('!'))) {
    return ['!*']
  }
  // Why: rg reads --glob as a gitignore line, where a leading # makes a comment and drops the filter.
  return withUnicodeSpellings(globs.map((glob) => (glob.startsWith('#') ? `\\${glob}` : glob)))
}

/** True for a glob that selects files by extension (`*.ts`, `*.{ts,tsx}`, `*.ts*`). */
export function isFileExtensionGlob(glob: string): boolean {
  // Why: `*.ts*` (ts and tsx) fell to a plain --glob, which lets rg bring back git-ignored files.
  return /^(?:\*\*\/)?\*\.[\w.{},-]+\*?$/.test(glob)
}

/** File extensions with trailing exclusions, optionally scoped to one plain folder. */
export function fileExtensionIncludes(
  includePattern: string
): { nameGlobs: string[]; negations: string; folder?: string[] } | null {
  const patterns = splitSearchGlobPatterns(includePattern, 'rg')
  const firstNegation = patterns.findIndex((glob) => glob.startsWith('!'))
  const end = firstNegation === -1 ? patterns.length : firstNegation
  const extensions = patterns.slice(0, end)
  const negations = patterns.slice(end)
  // A later rg glob wins, so an include after a negation re-includes files.
  if (extensions.length === 0 || negations.some((glob) => !glob.startsWith('!'))) {
    return null
  }
  if (extensions.every(isFileExtensionGlob)) {
    return {
      nameGlobs: extensions.map((glob) => glob.replace(/^\*\*\//, '')),
      negations: negations.join(',')
    }
  }
  let folder: string[] | undefined
  const nameGlobs: string[] = []
  for (const extension of extensions) {
    const scoped = /^(.+\/\*\*)\/([^/]+)$/s.exec(extension)
    if (!scoped || !isFileExtensionGlob(scoped[2])) {
      return null
    }
    const segments = singleIncludeFolderSegments(scoped[1])
    if (!segments || (folder && segments.join('/') !== folder.join('/'))) {
      return null
    }
    folder = segments
    nameGlobs.push(scoped[2])
  }
  return { folder, nameGlobs, negations: negations.join(',') }
}

/** Path segments when the include is one root-relative path (`packages/app`, or `src/**` as Find in Folder writes it), else null. */
export function singleIncludeFolderSegments(
  includePattern: string,
  platform: NodeJS.Platform = process.platform
): string[] | null {
  const patterns = splitSearchGlobPatterns(includePattern, 'rg').map(rootDotSlashGlob)
  // Without a slash before its end, a name matches at any depth, so it is not one path.
  const folder =
    patterns.length === 1 && /\/[^/]/.test(patterns[0])
      ? patterns[0].replace(/^\//, '').replace(/\/(?:\*\*|\/*)$/, '')
      : undefined
  // An unescaped glob character, or an escaped slash, makes it more than one plain folder path.
  if (!folder || !/^(?:\\[^/]|[^\\*?[\]{}!])+$/.test(folder)) {
    return null
  }
  const segments = folder.split('/').map((segment) => segment.replace(/\\(.)/gu, '$1'))
  // rg searches a folder it is told to search even when a glob excludes it, so Git's and jj's own data stay with the glob.
  // On Windows a backslash left in a name separates folders, so `..\\out` would leave the root.
  const isUnsafe = (segment: string): boolean =>
    ['', '.', '..', '.git', '.jj'].includes(segment) ||
    (platform === 'win32' && segment.includes('\\'))
  return segments.some(isUnsafe) ? null : segments
}
