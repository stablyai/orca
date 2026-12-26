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
      const trimmed = current.trim()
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
  const trimmed = current.trim()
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

// Why: `./src` names the top-level `src`; rg reads globs as gitignore lines, where that is `/src` and `./src` matches nothing.
function rootDotSlashGlob(glob: string): string {
  const negation = glob.startsWith('!') ? '!' : ''
  const rest = glob.slice(negation.length)
  const rooted = rest.replace(/^(?:\.\/+)+/, '')
  return rooted === rest || !rooted ? glob : `${negation}/${rooted}`
}

// Why: macOS often stores names decomposed (NFD) while typed globs are composed (NFC), and rg matches
// glob bytes exactly; a class is left alone because renormalizing would change its members.
function withUnicodeSpellings(globs: string[]): string[] {
  return globs.flatMap((glob) =>
    glob.includes('[') ? [glob] : [...new Set([glob, glob.normalize('NFC'), glob.normalize('NFD')])]
  )
}

export function toRgExcludeGlobs(excludePattern: string, withDescendants = false): string[] {
  const globs = splitSearchGlobPatterns(excludePattern, 'rg').map(rootDotSlashGlob)
  return withUnicodeSpellings(
    (withDescendants ? globs.flatMap(expandSearchGlob) : globs).map((glob) => `!${glob}`)
  )
}

export function toRgIncludeGlobs(includePattern: string): string[] {
  const patterns = splitSearchGlobPatterns(includePattern, 'rg').map(rootDotSlashGlob)
  const globs = patterns.flatMap((pat) => (pat.startsWith('!') ? [pat] : expandSearchGlob(pat)))
  // Why: an include that expands to nothing (e.g. `/`) must match nothing, not drop the filter, even beside a negation.
  if (patterns.some((pat) => !pat.startsWith('!')) && globs.every((glob) => glob.startsWith('!'))) {
    return ['!*']
  }
  // Why: rg reads --glob as a gitignore line, where a leading # makes a comment and drops the filter.
  return withUnicodeSpellings(globs.map((glob) => (glob.startsWith('#') ? `\\${glob}` : glob)))
}

/** Path segments when the include is one root-relative path (`packages/app`, or `src/**` as Find in Folder writes it), else null. */
export function singleIncludeFolderSegments(
  includePattern: string,
  platform: NodeJS.Platform = process.platform
): string[] | null {
  const patterns = splitSearchGlobPatterns(includePattern, 'rg').map(rootDotSlashGlob)
  // Without a slash the name matches at any depth, so it is not one path.
  return patterns.length === 1 && patterns[0].replace(/\/+$/, '').includes('/')
    ? plainPathSegments(patterns[0], platform)
    : null
}

/** The name when the include is one plain name that matches at any depth (`src`), else null. */
export function singleIncludeName(
  includePattern: string,
  platform: NodeJS.Platform = process.platform
): string | null {
  const patterns = splitSearchGlobPatterns(includePattern, 'rg')
  const segments = patterns.length === 1 ? plainPathSegments(patterns[0], platform) : null
  return segments?.length === 1 && !/^\/|\/\*\*$/.test(patterns[0]) ? segments[0] : null
}

function plainPathSegments(pattern: string, platform: NodeJS.Platform): string[] | null {
  const folder = pattern.replace(/^\//, '').replace(/\/(?:\*\*|\/*)$/, '')
  // An unescaped glob character, or an escaped slash, makes it more than one plain folder path.
  if (!/^(?:\\[^/]|[^\\*?[\]{}!])+$/.test(folder)) {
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
