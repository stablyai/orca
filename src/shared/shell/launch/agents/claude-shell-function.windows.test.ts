import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { runProcess } from '@orca/process-host'
import { CLAUDE_HOOK_PLUGIN_DIR_ENV } from '../../../agent-hook-listener/providers/claude/claude-hook-plugin'
import { quotePowerShellLiteral } from '../powershell-native-argument'
import { getPowerShellAgentWrappers } from './powershell-agent-wrappers'
import { getPosixClaudeShellFunction } from './claude-shell-function'

it.skipIf(process.platform !== 'win32')(
  "drops only Orca's plugins for a refused account and restores them for an allowed one",
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'Orca Claude Wrapper '))
    try {
      const bin = join(root, 'bin')
      const hook = join(root, 'hook')
      await mkdir(bin)
      await mkdir(join(hook, 'hooks'), { recursive: true })
      await writeFile(join(hook, 'hooks', 'hooks.json'), '{}')
      await writeFile(join(bin, 'claude.cmd'), '@echo [%CLAUDE_CODE_PLUGIN_DIRS%]\r\n')
      // Already hooked through settings: a hook plugin already listed must stay without a settings reread.
      await mkdir(join(root, 'Hooked'))
      await writeFile(join(root, 'Hooked', 'settings.json'), '{"command":".orca/agent-hooks"}')
      const env = Object.fromEntries(
        Object.entries(process.env).filter(
          ([key]) => !/^(ORCA_|CLAUDE_)/i.test(key) && key.toUpperCase() !== 'PATH'
        )
      )
      const result = await runProcess({
        program: 'powershell.exe',
        args: [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          [
            getPowerShellAgentWrappers(),
            `$env:CLAUDE_CONFIG_DIR = ${quotePowerShellLiteral(join(root, 'Refused'))}; claude`,
            `$env:CLAUDE_CONFIG_DIR = ${quotePowerShellLiteral(join(root, 'Allowed'))}; claude`,
            `$env:CLAUDE_CODE_PLUGIN_DIRS = ${quotePowerShellLiteral(`C:\\user\\one;${hook}`)}`,
            `$env:CLAUDE_CONFIG_DIR = ${quotePowerShellLiteral(join(root, 'Hooked'))}; claude`
          ].join('\n')
        ],
        cwd: root,
        env: {
          ...env,
          PATH: `${bin};${process.env.PATH ?? process.env.Path ?? ''}`,
          CLAUDE_CODE_PLUGIN_DIRS: 'C:\\user\\one;C:\\orca\\view;C:\\user\\two',
          ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR: 'C:\\orca\\view',
          [CLAUDE_HOOK_PLUGIN_DIR_ENV]: hook,
          // Main keys Windows folders in lowercase.
          ORCA_CLAUDE_REFUSED_CONFIG_DIRS: `c:\\elsewhere\n${join(root, 'refused').toLowerCase()}`
        }
      })
      expect(result.stderr).toBe('')
      expect(result.stdout.trim().split(/\r?\n/)).toEqual([
        '[C:\\user\\one;C:\\user\\two]',
        `[C:\\user\\one;C:\\user\\two;C:\\orca\\view;${hook}]`,
        `[C:\\user\\one;C:\\orca\\view;${hook}]`
      ])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }
)

const GIT_BASH = 'C:\\Program Files\\Git\\bin\\bash.exe'

it.skipIf(process.platform !== 'win32' || !existsSync(GIT_BASH))(
  'matches a refused account in Git Bash whatever its separators',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'Orca Claude Git Bash '))
    try {
      const bin = join(root, 'bin')
      await mkdir(bin)
      await writeFile(
        join(bin, 'claude'),
        '#!/bin/sh\nprintf "[%s]\\n" "${CLAUDE_CODE_PLUGIN_DIRS-}"\n'
      )
      await writeFile(join(root, 'wrapper.sh'), getPosixClaudeShellFunction())
      // The lowercase native, slashed and /c/ forms main exports for a refused folder.
      const native = join(root, 'refused').toLowerCase()
      const slashed = native.replaceAll('\\', '/')
      const msys = slashed.replace(/^([a-z]):\//, '/$1/')
      const mixed = join(root, 'Refused').replace(/\\(?=[^\\]*$)/, '/')
      const script = [
        `export PATH="$(cygpath -u '${bin}'):$PATH"`,
        `source "$(cygpath -u '${join(root, 'wrapper.sh')}')"`,
        `CLAUDE_CONFIG_DIR='${join(root, 'Refused').replaceAll('\\', '/')}' claude`,
        `CLAUDE_CONFIG_DIR='${mixed}\\' claude`,
        `CLAUDE_CONFIG_DIR='${msys}' claude`,
        `CLAUDE_CONFIG_DIR='${join(root, 'Allowed')}' claude`
      ].join('\n')
      const result = await runProcess({
        program: GIT_BASH,
        args: ['-c', script],
        cwd: root,
        env: {
          ...Object.fromEntries(
            Object.entries(process.env).filter(([key]) => !/^(ORCA_|CLAUDE_)/i.test(key))
          ),
          CLAUDE_CODE_PLUGIN_DIRS: 'C:\\user\\one;C:\\orca\\view\\',
          ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR: 'C:\\orca\\view',
          ORCA_CLAUDE_REFUSED_CONFIG_DIRS: [native, slashed, msys].join('\n')
        }
      })
      expect(result.stdout.trim().split(/\r?\n/)).toEqual([
        '[C:\\user\\one]',
        '[C:\\user\\one]',
        '[C:\\user\\one]',
        '[C:\\user\\one;C:\\orca\\view\\;C:\\orca\\view]'
      ])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }
)
