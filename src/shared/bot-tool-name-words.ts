// Why: kept apart from bot-tools.ts, which holds the tool types; this is only the name heuristic.
// Words a package or host name carries that say nothing about which tool it is.
const NAME_NOISE = new Set([
  'mcp',
  'server',
  'servers',
  'api',
  'www',
  'app',
  'com',
  'io',
  'dev',
  'ai'
])

export const meaningful = (words: readonly string[]): string =>
  words
    .map((word) => word.toLowerCase().replace(/[^a-z0-9]/g, ''))
    .filter((word) => word && !NAME_NOISE.has(word))
    .join('-')
    .slice(0, 64)

// A script's extension, and file or folder names that say nothing about which tool it is.
const SCRIPT_EXTENSION =
  /(?:\.(?:min|bundle|esm|cjs|prod))?\.(?:[cm]?[jt]s|py|pyz|rb|php|sh|jar|exe|cmd|bat)$/i
const GENERIC_WORDS = [
  'index',
  'main',
  'cli',
  'client',
  'server',
  'app',
  'run',
  'start',
  'tool',
  'tools',
  'stdio',
  'http',
  'sse'
]
const GENERIC_WORD = new Set(GENERIC_WORDS)
const GENERIC_PATH_PART = new Set([
  ...GENERIC_WORDS,
  'mcp',
  'dist',
  'build',
  'out',
  'src',
  'bin',
  '.bin',
  'lib',
  'esm',
  'cjs',
  'umd',
  'node_modules',
  // System folders a path passes through on the way to a project.
  'opt',
  'usr',
  'local',
  'home',
  'users',
  'srv',
  'var',
  'tmp'
])
const LOCAL_PATH_START = /^(?:\.{0,2}[\\/]|~[\\/]|[A-Za-z]:[\\/])/
const DRIVE_OR_VERSION = /^(?:[A-Za-z]:|v?\d+(?:\.\d+)*(?:-[\w.]+)?)$/i
const DIRECTORY_FLAGS = new Set(['--directory', '--cwd'])
// Commands whose first plain argument is the server's own script.
const SCRIPT_RUNNERS = new Set([
  'node',
  'bun',
  'deno',
  'tsx',
  'ts-node',
  'python',
  'python3',
  'uv',
  'ruby',
  'php',
  'bash',
  'sh',
  'java'
])

const runsScript = (command: string): boolean =>
  SCRIPT_RUNNERS.has((command.split(/[\\/]/).pop() ?? '').replace(/\.exe$/i, '').toLowerCase())

// A part a build or release makes, not a project name: v2, 2.0.0-beta+5, esm2022, umd, min.
const BUILD_PART = /^(?:v?\d+(?:\.\d+)*(?:[-+][\w.+-]*)?|(?:esm|es|cjs|umd)\d*|min|bundle)$/i
const HOME_FOLDERS = new Set(['users', 'home'])

const slugWords = (part: string): string[] =>
  part
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)

// Why: drop noise words (weather-mcp → weather) unless that leaves no real word (my-app stays).
function folderName(words: readonly string[]): string {
  const kept = words.filter((word) => !NAME_NOISE.has(word))
  return (kept.some((word) => /^[a-z]{3,}$/.test(word)) ? kept : words).join('-').slice(0, 64)
}

// Why: a local script path (`node /Users/me/weather/build/index.js`) would otherwise squash every
// folder into one name; take the script's own name, else the nearest folder that says more.
// Returns '' when no part qualifies, so the caller keeps the old reading.
export function nameFromLocalPath(path: string, isDirectory: boolean): string {
  const segments = path.split(/[\\/]/).filter(Boolean)
  // Why: the folder under Users/ or home/ is a person, not a tool; never climb to it.
  const homeAt = segments.findIndex((segment) => HOME_FOLDERS.has(segment.toLowerCase()))
  const floor = homeAt === -1 ? 0 : homeAt + 2
  for (let index = segments.length - 1; index >= floor; index -= 1) {
    const segment = segments[index] ?? ''
    if (!isDirectory && index === segments.length - 1 && SCRIPT_EXTENSION.test(segment)) {
      // The script's own name, before any build suffix (`weather.esm.min.js`), letters only.
      const words = slugWords(segment.split('.')[0] ?? '').filter(
        (word) => !GENERIC_WORD.has(word) && !NAME_NOISE.has(word)
      )
      if (words.length > 0 && words.every((word) => /^[a-z]{2,}$/.test(word))) {
        return words.join('-').slice(0, 64)
      }
      continue
    }
    if (
      GENERIC_PATH_PART.has(segment.toLowerCase()) ||
      DRIVE_OR_VERSION.test(segment) ||
      BUILD_PART.test(segment) ||
      segment.startsWith('@')
    ) {
      continue
    }
    const words = slugWords(segment)
    if (words.some((word) => /^[a-z]{2,}$/.test(word))) {
      return folderName(words)
    }
  }
  return ''
}

// Why: only the command itself, a script given as a plain argument or a `--directory` value is
// surely the server's own path. Option values (`--config`, `--token`) and anything holding `@`
// (a version, user or secret) say nothing about its name, so they keep the old reading.
export function serverPathKind(
  parts: readonly string[],
  index: number
): 'file' | 'directory' | undefined {
  const part = parts[index] ?? ''
  const before = parts[index - 1] ?? ''
  const next = parts[index + 1] ?? ''
  if (!LOCAL_PATH_START.test(part) || /[^\\/]@/.test(part)) {
    return undefined
  }
  if (DIRECTORY_FLAGS.has(before)) {
    // Why: `uv --directory DIR run …`; anything else after DIR means DIR was cut at a space.
    return next === 'run' || next.startsWith('-') ? 'directory' : undefined
  }
  // Why: the detail is joined on spaces, so `C:\Program Files\…` arrives cut; keep the old reading then.
  const cutAtSpace = /[\\/]/.test(next) && !next.startsWith('-') && !LOCAL_PATH_START.test(next)
  const isFile =
    !cutAtSpace &&
    (index === 0 ||
      (runsScript(parts[0] ?? '') &&
        // Why: what follows an option (`-r preload.js`, `--config x.js`) may be its value; `-jar` is the server.
        (!before.startsWith('-') || before === '-jar') &&
        SCRIPT_EXTENSION.test(part)))
  return isFile ? 'file' : undefined
}
