import { copyFile, link, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { runProcess } from '@orca/process-host'
import {
  CLAUDE_HOOK_PLUGIN_DIR_ENV,
  CLAUDE_REFUSED_CONFIG_DIRS_ENV
} from '../../../agent-hook-listener/providers/claude/claude-hook-plugin'
import {
  getPowerShellEscapeNativeArgsFunction,
  quotePowerShellLiteral
} from '../powershell-native-argument'
import { getPowerShellClaudeShellFunction } from './claude-shell-function'

const isWindows = process.platform === 'win32'

describe.skipIf(!isWindows)('PowerShell claude wrapper passive refusal handling', () => {
  it('strips only Orca dirs for refused accounts, restores on allowed, and keeps the hook skip-gate at zero settings scans', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-ps-claude-refusal-'))
    try {
      const binDir = join(root, 'bin')
      await mkdir(binDir, { recursive: true })
      const claudeExe = join(binDir, 'claude.exe')
      await link(process.execPath, claudeExe).catch(() => copyFile(process.execPath, claudeExe))
      const printEnv = join(root, 'print-env.js')
      await writeFile(
        printEnv,
        'console.log(JSON.stringify({ plugins: process.env.CLAUDE_CODE_PLUGIN_DIRS ?? null }))'
      )

      const refused = join(root, 'acct-refused')
      const allowed = join(root, 'acct-allowed')
      const viewDir = join(root, 'orca-view')
      const hookDir = join(root, 'orca-hook')
      const userDir = join(root, 'user-plugin')
      const pointer = join(root, 'pointer')
      await mkdir(join(hookDir, 'hooks'), { recursive: true })
      await writeFile(join(hookDir, 'hooks', 'hooks.json'), '{}')
      await mkdir(allowed, { recursive: true })
      await writeFile(join(allowed, 'settings.json'), '{}')
      await writeFile(pointer, refused)

      const script = [
        "$ErrorActionPreference = 'Stop'",
        `$env:PATH = ${quotePowerShellLiteral(`${binDir};`)} + $env:PATH`,
        getPowerShellEscapeNativeArgsFunction(),
        getPowerShellClaudeShellFunction(),
        `claude ${quotePowerShellLiteral(printEnv)}`,
        `[IO.File]::WriteAllText(${quotePowerShellLiteral(pointer)}, ${quotePowerShellLiteral(allowed)})`,
        `claude ${quotePowerShellLiteral(printEnv)}`,
        // Hook plugin already present: override Select-String to fail if the skip-gate is broken.
        "function Global:Select-String { throw 'skip-gate failed: settings.json scanned' }",
        `$env:CLAUDE_CONFIG_DIR = ${quotePowerShellLiteral(allowed)}`,
        `$env:ORCA_CLAUDE_INJECTED_CONFIG_DIR = ''`,
        `$env:CLAUDE_CODE_PLUGIN_DIRS = ${quotePowerShellLiteral(`${userDir};${hookDir}`)}`,
        `claude ${quotePowerShellLiteral(printEnv)}`
      ].join('\n')

      const res = await runProcess({
        program: 'powershell.exe',
        args: [
          '-NoProfile',
          '-NonInteractive',
          '-ExecutionPolicy',
          'Restricted',
          '-Command',
          script
        ],
        cwd: root,
        env: {
          ...Object.fromEntries(
            Object.entries(process.env).filter(([k]) => !k.startsWith('ORCA_'))
          ),
          ORCA_CLAUDE_PROFILE_POINTER: pointer,
          ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR: viewDir,
          [CLAUDE_HOOK_PLUGIN_DIR_ENV]: hookDir,
          [CLAUDE_REFUSED_CONFIG_DIRS_ENV]: `${refused.replace(/\\/g, '/')}///`,
          CLAUDE_CODE_PLUGIN_DIRS: `${userDir};${viewDir.replace(/\\/g, '/')}///;${hookDir}\\`
        }
      })

      expect(res.code, JSON.stringify(res)).toBe(0)
      const lines: unknown[] = res.stdout
        .trim()
        .split(/\r?\n/)
        .map((line) => JSON.parse(line))
      expect(lines).toEqual([
        { plugins: userDir },
        { plugins: `${userDir};${viewDir.replace(/\\/g, '/')}///;${hookDir}\\` },
        { plugins: `${userDir};${hookDir};${viewDir}` }
      ])

      // Switching pointer to System default checks $HOME/.claude, not stale ORCA_CLAUDE_CONFIG_DIR.
      await writeFile(pointer, '')
      const defaultScript = [
        "$ErrorActionPreference = 'Stop'",
        `$env:PATH = ${quotePowerShellLiteral(`${binDir};`)} + $env:PATH`,
        getPowerShellEscapeNativeArgsFunction(),
        getPowerShellClaudeShellFunction(),
        `claude ${quotePowerShellLiteral(printEnv)}`
      ].join('\n')
      const resDefault = await runProcess({
        program: 'powershell.exe',
        args: [
          '-NoProfile',
          '-NonInteractive',
          '-ExecutionPolicy',
          'Restricted',
          '-Command',
          defaultScript
        ],
        cwd: root,
        env: {
          ...Object.fromEntries(
            Object.entries(process.env).filter(([k]) => !k.startsWith('ORCA_'))
          ),
          HOME: root,
          USERPROFILE: root,
          ORCA_CLAUDE_PROFILE_POINTER: pointer,
          ORCA_CLAUDE_CONFIG_DIR: allowed,
          ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR: viewDir,
          [CLAUDE_REFUSED_CONFIG_DIRS_ENV]: join(root, '.claude'),
          CLAUDE_CODE_PLUGIN_DIRS: `${userDir};${viewDir}`
        }
      })
      expect(resDefault.code, JSON.stringify(resDefault)).toBe(0)
      expect(JSON.parse(resDefault.stdout.trim())).toEqual({ plugins: userDir })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
