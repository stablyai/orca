import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import path from 'node:path'
import {
  getTuiAgentDetectCommands,
  TUI_AGENT_CONFIG
} from '../../../../src/shared/agent-launch/catalog/tui-agent-config'

// Login shells add these back from /etc, whatever PATH the app was given.
const SYSTEM_PATH_DIRS = [
  '/usr/local/sbin',
  '/usr/local/bin',
  '/usr/sbin',
  '/usr/bin',
  '/sbin',
  '/bin',
  '/snap/bin',
  '/opt/homebrew/bin'
]

const AGENT_PROGRAMS = new Set(Object.values(TUI_AGENT_CONFIG).flatMap(getTuiAgentDetectCommands))

function hasAgentProgram(dir: string): boolean {
  return [...AGENT_PROGRAMS].some((name) => existsSync(path.join(dir, name)))
}

/** Programs can run from a folder that may not be listed; its links then stay empty. */
function listIfReadable(dir: string): string[] {
  try {
    return readdirSync(dir)
  } catch {
    return []
  }
}

function quoteSh(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`
}

/**
 * Replaces each inherited PATH folder that holds a real agent program with links to everything else in it.
 * Folders the spec added itself, such as its stand-ins, stay as they are.
 */
export function hideInheritedAgentPrograms(args: {
  inheritedPath: string
  requestedPath: string
  isolatedHome: string
}): string {
  const { inheritedPath, requestedPath, isolatedHome } = args
  const inheritedDirs = inheritedPath.split(':').filter((dir) => path.isAbsolute(dir))
  const linkRoot = path.join(path.dirname(isolatedHome), 'agent-free-bin')
  const replacements = new Map<string, string>()
  for (const dir of new Set([...inheritedDirs, ...SYSTEM_PATH_DIRS])) {
    if (!hasAgentProgram(dir)) {
      continue
    }
    const realDir = realpathSync(dir)
    const linkDir = path.join(
      linkRoot,
      createHash('sha256').update(realDir).digest('hex').slice(0, 16)
    )
    if (!existsSync(linkDir)) {
      mkdirSync(linkDir, { recursive: true })
      for (const name of listIfReadable(realDir)) {
        if (!AGENT_PROGRAMS.has(name)) {
          symlinkSync(path.join(realDir, name), path.join(linkDir, name))
        }
      }
    }
    replacements.set(dir, linkDir)
  }
  if (replacements.size === 0) {
    return requestedPath
  }
  const loginProfile = [
    'PATH=":$PATH:"',
    ...[...replacements].flatMap(([dir, linkDir]) => [
      `d=${quoteSh(dir)} r=${quoteSh(linkDir)}`,
      'while case "$PATH" in *":$d:"*) true ;; *) false ;; esac; do',
      '  PATH=${PATH%%":$d:"*}:$r:${PATH#*":$d:"}',
      'done'
    ]),
    'PATH=${PATH#:}; PATH=${PATH%:}; export PATH; unset d r',
    ''
  ].join('\n')
  for (const file of ['.profile', '.zprofile']) {
    writeFileSync(path.join(isolatedHome, file), loginProfile)
  }
  return requestedPath
    .split(':')
    .map((dir) => replacements.get(dir) ?? dir)
    .join(':')
}
