#!/usr/bin/env node
// Usage: pnpm dev:chat-lab [--agent claude|codex|grok] [--scenario <id>] [--theme dark|light|system]
//                          [--width <px>] [--speed <n>|instant] [--no-panel] [--keep]
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { labChildEnv } from './lab-environment.mjs'
import { writeLabAgents } from './lab-agent-commands.mjs'
import { writeLabWorkspace } from './lab-workspace.mjs'

const repoRoot = path.resolve(import.meta.dirname, '../../../..')
const AGENTS = ['claude', 'codex', 'grok']
const THEMES = ['dark', 'light', 'system']

const { values } = parseArgs({
  args: process.argv.slice(2).filter((arg) => arg !== '--'),
  options: {
    agent: { type: 'string', default: 'claude' },
    scenario: { type: 'string', default: 'short' },
    theme: { type: 'string', default: 'dark' },
    width: { type: 'string', default: 'full' },
    speed: { type: 'string', default: '1' },
    'no-panel': { type: 'boolean', default: false },
    keep: { type: 'boolean', default: false },
    help: { type: 'boolean', short: 'h', default: false }
  }
})

if (values.help) {
  console.log(
    'Usage: pnpm dev:chat-lab [--agent claude|codex|grok] [--scenario <id>] [--theme dark|light|system] [--width <px>|full] [--speed <n>|instant] [--no-panel] [--keep]\nSee docs/agents-md-refs/native-chat-lab.md'
  )
  process.exit(0)
}
function requireOneOf(name, value, allowed) {
  if (!allowed.includes(value)) {
    console.error(`[chat-lab] --${name} must be one of: ${allowed.join(', ')}`)
    process.exit(2)
  }
}
requireOneOf('agent', values.agent, AGENTS)
requireOneOf('theme', values.theme, THEMES)
if (values.width !== 'full' && !(Number(values.width) >= 280)) {
  console.error('[chat-lab] --width must be "full" or a number of pixels, 280 or more')
  process.exit(2)
}
if (
  values.speed !== 'instant' &&
  !(Number(values.speed) > 0 && Number.isFinite(Number(values.speed)))
) {
  console.error('[chat-lab] --speed must be "instant" or a positive number')
  process.exit(2)
}

// macOS limits a Unix socket path to 103 bytes, which a long home folder can use up.
const homeCache = path.join(os.homedir(), '.cache', 'orca-chat-lab')
const socketFits = Buffer.byteLength(path.join(homeCache, 'run-XXXXXX', 'hub.sock')) <= 103
const cacheRoot = socketFits ? homeCache : path.join(os.tmpdir(), 'orca-chat-lab')
mkdirSync(cacheRoot, { recursive: true })
const runDir = realpathSync(mkdtempSync(path.join(cacheRoot, 'run-')))
const home = path.join(runDir, 'home')
mkdirSync(home, { recursive: true, mode: 0o700 })
const socketPath =
  process.platform === 'win32'
    ? `\\\\.\\pipe\\orca-chat-lab-${path.basename(runDir)}`
    : path.join(runDir, 'hub.sock')
const workspace = writeLabWorkspace(path.join(runDir, 'demo-app'))
const commands = writeLabAgents({
  binDir: path.join(runDir, 'bin'),
  socketPath,
  workspace,
  agents: AGENTS
})
const userDataPath = path.join(runDir, 'profile')

const child = spawn(
  process.execPath,
  [
    path.join(repoRoot, 'config/scripts/development/launch/run-electron-vite-dev.mjs'),
    '--config',
    'tests/tools/native-chat-lab/launch/electron.vite.config.ts'
  ],
  {
    cwd: repoRoot,
    stdio: 'inherit',
    env: labChildEnv({
      binDir: path.join(runDir, 'bin'),
      userDataPath,
      lab: {
        home,
        userDataPath,
        socketPath,
        theme: values.theme,
        commands,
        options: {
          agent: values.agent,
          scenario: values.scenario,
          width: values.width === 'full' ? null : Number(values.width),
          speed: values.speed === 'instant' ? 'instant' : Number(values.speed),
          panel: !values['no-panel'],
          workspace
        }
      }
    })
  }
)

function cleanup() {
  if (values.keep) {
    console.error(`[chat-lab] Kept ${runDir}`)
    return
  }
  rmSync(runDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
}
// The terminal sends Ctrl+C to the child too; wait for it so the profile is closed before removal.
process.on('SIGINT', () => {})
process.on('SIGTERM', () => child.kill('SIGTERM'))
child.on('error', (error) => {
  console.error(`[chat-lab] ${error.message}`)
  cleanup()
  process.exit(1)
})
child.on('exit', (code, signal) => {
  cleanup()
  process.exit(code ?? (signal ? 1 : 0))
})
