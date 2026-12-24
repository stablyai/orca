import { spawnSync } from 'node:child_process'
import { copyFile, link, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { runProcess } from '@orca/process-host'
import { CLAUDE_HOOK_PLUGIN_DIR_ENV } from '../../../agent-hook-listener/providers/claude/claude-hook-plugin'
import { quotePowerShellLiteral } from '../powershell-native-argument'
import { getPowerShellAgentWrappers } from './powershell-agent-wrappers'

const NPM_SHIM = `@ECHO off\r\n"%~dp0\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe" %*\r\n`
const PROMPT = 'first line\nsecond "quoted words" line\nC:\\last\\'

// Why native: only a real batch file ends its arguments at the first newline.
it.each(['powershell.exe', 'pwsh.exe'])(
  'never hands %s a multi-line prompt cut by a claude.cmd shim',
  async (powershell) => {
    const available =
      process.platform === 'win32' &&
      spawnSync(powershell, ['-NoProfile', '-Command', 'exit 0'], { windowsHide: true }).status ===
        0
    if (!available) {
      return
    }
    const root = await mkdtemp(join(tmpdir(), 'orca npm claude '))
    try {
      const bin = join(root, 'node_modules', '@anthropic-ai', 'claude-code', 'bin')
      const claude = join(bin, 'claude.exe')
      const capture = join(root, 'capture.js')
      await mkdir(bin, { recursive: true })
      await link(process.execPath, claude).catch(() => copyFile(process.execPath, claude))
      await writeFile(capture, 'console.log(JSON.stringify(process.argv.slice(2)))')
      await writeFile(join(root, 'claude.cmd'), NPM_SHIM)
      const run = () =>
        runProcess({
          program: powershell,
          args: [
            '-NoProfile',
            '-NonInteractive',
            '-Command',
            [
              `$env:PATH = ${quotePowerShellLiteral(`${root};`)} + $env:PATH`,
              getPowerShellAgentWrappers(),
              `claude ${quotePowerShellLiteral(capture)} ${quotePowerShellLiteral(PROMPT)}`,
              'exit $LASTEXITCODE'
            ].join('\n')
          ],
          cwd: root,
          env: {
            ...Object.fromEntries(
              Object.entries(process.env).filter(([key]) => !key.startsWith('ORCA_'))
            ),
            [CLAUDE_HOOK_PLUGIN_DIR_ENV]: join(root, 'plugin')
          }
        })

      const delivered = await run()
      expect(delivered.code, JSON.stringify(delivered)).toBe(0)
      expect(JSON.parse(delivered.stdout)).toEqual([PROMPT])

      // A batch file that wraps something else is refused, not run with half the prompt.
      await rm(join(root, 'node_modules'), { recursive: true })
      await writeFile(join(root, 'claude.cmd'), '@echo ran %*\r\n')
      const refused = await run()
      expect(refused.code, JSON.stringify(refused)).toBe(1)
      expect(refused.stdout).not.toContain('ran')
      expect(refused.stderr).toContain('multi-line prompt')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }
)
