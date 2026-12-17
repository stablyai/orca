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

// Suffixes a build adds before the extension (`index.esm.min.js`).
const BUILD_SUFFIX = /\.(?:min|bundle|esm|cjs|umd|prod|v?\d+)$/i
// A part a build or release makes, not a project name: v2, 2.0.0-beta+5, esm2022, umd, min.
const BUILD_PART = /^(?:v?\d+(?:\.\d+)*(?:[-+][\w.+-]*)?|(?:esm|es|cjs|umd)\d*|min|bundle)$/i

// Why: a local script path (`node /Users/me/weather/build/index.js`) would otherwise squash every
// folder into one name; take the script's own name, else the nearest folder that says more.
// Returns '' when no part qualifies, so the caller keeps the old reading.
export function nameFromLocalPath(path: string, isDirectory: boolean): string {
  const segments = path.split(/[\\/]/).filter(Boolean).toReversed()
  for (const [index, segment] of segments.entries()) {
    const isScript = !isDirectory && index === 0 && SCRIPT_EXTENSION.test(segment)
    let part = isScript ? segment.replace(SCRIPT_EXTENSION, '') : segment
    while (isScript && BUILD_SUFFIX.test(part)) {
      part = part.replace(BUILD_SUFFIX, '')
    }
    if (
      GENERIC_PATH_PART.has(part.toLowerCase()) ||
      DRIVE_OR_VERSION.test(part) ||
      BUILD_PART.test(part) ||
      part.startsWith('@')
    ) {
      continue
    }
    const words = part
      .split(/[-_.]/)
      .filter((word) => !isScript || !GENERIC_WORD.has(word.toLowerCase()))
    const name = meaningful(words)
    // Why: a name needs one real word (3+ letters); `a1` or `x` says less than the folder above.
    if (name && words.some((word) => /^[A-Za-z]{3,}/.test(word))) {
      return name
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
        // Why: the value of an option (`-r preload.js`, `--config x.js`) isn't the server; `-jar` is.
        (!before.startsWith('-') || before.includes('=') || before === '-jar') &&
        SCRIPT_EXTENSION.test(part)))
  return isFile ? 'file' : undefined
}
