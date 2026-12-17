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
  'node_modules'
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

// Why: a local script path (`node /Users/me/weather/build/index.js`) would otherwise squash every
// folder into one name; take the script's own name, else the nearest folder that says more.
// Returns '' when no part says more, so the caller keeps the old reading.
export function nameFromLocalPath(path: string): string {
  const segments = path.split(/[\\/]/).filter(Boolean).toReversed()
  for (const [index, segment] of segments.entries()) {
    const isScript = index === 0 && SCRIPT_EXTENSION.test(segment)
    const part = isScript ? segment.replace(SCRIPT_EXTENSION, '') : segment
    if (
      GENERIC_PATH_PART.has(part.toLowerCase()) ||
      DRIVE_OR_VERSION.test(part) ||
      part.startsWith('@')
    ) {
      continue
    }
    const name = meaningful(
      part.split(/[-_.]/).filter((word) => !isScript || !GENERIC_WORD.has(word.toLowerCase()))
    )
    if (name) {
      return name
    }
  }
  return ''
}

// Why: only the command itself, a script given as a plain argument or a `--directory` value is
// surely the server's own path. Option values (`--config`, `--token`) and anything holding `@`
// (a version, user or secret) say nothing about its name, so they keep the old reading.
export function isServerPath(parts: readonly string[], index: number): boolean {
  const part = parts[index] ?? ''
  const before = parts[index - 1] ?? ''
  const next = parts[index + 1] ?? ''
  if (!LOCAL_PATH_START.test(part) || /[^\\/]@/.test(part)) {
    return false
  }
  if (DIRECTORY_FLAGS.has(before)) {
    // Why: `uv --directory DIR run …`; anything else after DIR means DIR was cut at a space.
    return next === 'run' || next.startsWith('-')
  }
  // Why: the detail is joined on spaces, so `C:\Program Files\…` arrives cut; keep the old reading then.
  const cutAtSpace = /[\\/]/.test(next) && !next.startsWith('-') && !LOCAL_PATH_START.test(next)
  return (
    !cutAtSpace &&
    (index === 0 ||
      (runsScript(parts[0] ?? '') &&
        (!before.startsWith('--') || before.includes('=')) &&
        SCRIPT_EXTENSION.test(part)))
  )
}
