import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { runProcess } from '@orca/process-host'
import { CLAUDE_HOOK_PLUGIN_DIR_ENV } from '../../../agent-hook-listener/providers/claude/claude-hook-plugin'
import { quotePowerShellLiteral } from '../powershell-native-argument'
import { getPowerShellAgentWrappers } from './powershell-agent-wrappers'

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
            `$env:CLAUDE_CONFIG_DIR = ${quotePowerShellLiteral(join(root, 'Allowed'))}; claude`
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
        `[C:\\user\\one;C:\\user\\two;C:\\orca\\view;${hook}]`
      ])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }
)
