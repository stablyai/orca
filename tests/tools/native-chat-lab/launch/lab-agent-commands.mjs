import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const entry = path.resolve(import.meta.dirname, '../agent/lab-agent-entry.ts')
// Answered by the wrapper itself: Orca gives a version check about a second.
const VERSIONS = {
  claude: '2.1.326 (Claude Code)',
  codex: 'codex-cli 0.170.0',
  grok: 'grok 1.0.77'
}

/** Writes one executable per agent that runs the simulator, and returns their paths. */
export function writeLabAgents({ binDir, socketPath, workspace, agents }) {
  mkdirSync(binDir, { recursive: true })
  return Object.fromEntries(
    agents.map((agent) => {
      const args = [
        process.execPath,
        '--disable-warning=MODULE_TYPELESS_PACKAGE_JSON',
        entry,
        agent,
        socketPath,
        workspace
      ]
      if (process.platform === 'win32') {
        const file = path.join(binDir, `${agent}.cmd`)
        writeFileSync(
          file,
          `@echo off\r\nif "%~1"=="--version" (echo ${VERSIONS[agent]}& exit /b 0)\r\n${args.map((arg) => `"${arg}"`).join(' ')} %*\r\n`
        )
        return [agent, file]
      }
      const file = path.join(binDir, agent)
      const quoted = args.map((arg) => `'${arg.replaceAll("'", `'\\''`)}'`).join(' ')
      writeFileSync(
        file,
        `#!/bin/sh\ncase "$1" in --version|-v) echo '${VERSIONS[agent]}'; exit 0;; esac\nexec ${quoted} "$@"\n`
      )
      chmodSync(file, 0o755)
      return [agent, file]
    })
  )
}
