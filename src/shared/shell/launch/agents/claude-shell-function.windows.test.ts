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

function cleanOrcaEnv(root: string): NodeJS.ProcessEnv {
  return {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('ORCA_'))),
    [CLAUDE_HOOK_PLUGIN_DIR_ENV]: join(root, 'plugin')
  }
}

function isPowerShellAvailable(powershell: string): boolean {
  return (
    spawnSync(powershell, ['-NoProfile', '-Command', 'exit 0'], { windowsHide: true }).status === 0
  )
}

// Why native: only a real batch file ends its arguments at the first newline.
it.skipIf(process.platform !== 'win32').each(['powershell.exe', 'pwsh.exe'])(
  'never hands %s a multi-line prompt cut by a claude.cmd shim',
  async (powershell) => {
    if (!isPowerShellAvailable(powershell)) {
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
          env: cleanOrcaEnv(root)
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

// Why native: only Windows PowerShell execution policy blocks npm's unsigned claude.ps1 shim.
it.skipIf(process.platform !== 'win32').each(['powershell.exe', 'pwsh.exe'])(
  'runs npm Claude past a policy-blocked claude.ps1 shim in %s',
  async (powershell) => {
    if (!isPowerShellAvailable(powershell)) {
      return
    }
    const root = await mkdtemp(join(tmpdir(), 'orca npm [x] claude '))
    try {
      const pkg = join(root, 'node_modules', '@anthropic-ai', 'claude-code')
      const bin = join(pkg, 'bin')
      const claude = join(bin, 'claude.exe')
      const capture = join(root, 'capture.js')
      await mkdir(bin, { recursive: true })
      await link(process.execPath, claude).catch(() => copyFile(process.execPath, claude))
      await writeFile(
        capture,
        'console.log(JSON.stringify(process.argv.slice(2))); process.stdin.pipe(process.stdout); process.exitCode = 19'
      )
      await writeFile(join(root, 'claude.ps1'), "throw 'unexpected PowerShell shim'\r\n")

      const runUnderPolicy = (policy: 'Restricted' | 'AllSigned' | 'Bypass', invocation: string) =>
        runProcess({
          program: powershell,
          args: [
            '-NoProfile',
            '-NonInteractive',
            '-ExecutionPolicy',
            policy,
            '-Command',
            [
              'Set-StrictMode -Version Latest',
              "$ErrorActionPreference = 'Stop'",
              `$env:PATH = ${quotePowerShellLiteral(`${root};`)} + $env:PATH`,
              getPowerShellAgentWrappers(),
              invocation,
              'exit $LASTEXITCODE'
            ].join('\n')
          ],
          cwd: root,
          env: cleanOrcaEnv(root)
        })

      // 1) Modern npm layout (bin/claude.exe): bypasses claude.ps1 under Restricted and AllSigned.
      for (const policy of ['Restricted', 'AllSigned'] as const) {
        const res = await runUnderPolicy(
          policy,
          `'from stdin' | claude ${quotePowerShellLiteral(capture)} ${quotePowerShellLiteral(PROMPT)} 'arg & value'`
        )
        expect(res.code, `${policy}: ${JSON.stringify(res)}`).toBe(19)
        const lines = res.stdout.trim().split(/\r?\n/)
        expect(JSON.parse(lines[0]!)).toEqual([PROMPT, 'arg & value'])
        expect(lines[1]).toBe('from stdin')
      }

      // 2) Classic npm layout (cli.js): runs node.exe directly past claude.ps1 and claude.cmd.
      await rm(bin, { recursive: true, force: true })
      await writeFile(
        join(pkg, 'cli.js'),
        'console.log(JSON.stringify(process.argv.slice(2))); process.stdin.pipe(process.stdout); process.exitCode = 23'
      )
      const jsRes = await runUnderPolicy(
        'Restricted',
        `'from stdin' | claude ${quotePowerShellLiteral(PROMPT)} 'arg & value'`
      )
      expect(jsRes.code, JSON.stringify(jsRes)).toBe(23)
      const jsLines = jsRes.stdout.trim().split(/\r?\n/)
      expect(JSON.parse(jsLines[0]!)).toEqual([PROMPT, 'arg & value'])
      expect(jsLines[1]).toBe('from stdin')

      // Adjacent node.exe beside claude.ps1 is preferred even when PATH has no node.exe.
      const adjacentNode = join(root, 'node.exe')
      await link(process.execPath, adjacentNode).catch(() =>
        copyFile(process.execPath, adjacentNode)
      )
      const adjacentRes = await runProcess({
        program: powershell,
        args: [
          '-NoProfile',
          '-NonInteractive',
          '-ExecutionPolicy',
          'Restricted',
          '-Command',
          [
            'Set-StrictMode -Version Latest',
            "$ErrorActionPreference = 'Stop'",
            `$env:PATH = ${quotePowerShellLiteral(root)}`,
            getPowerShellAgentWrappers(),
            "claude 'adjacent'",
            'exit $LASTEXITCODE'
          ].join('\n')
        ],
        cwd: root,
        env: cleanOrcaEnv(root)
      })
      expect(adjacentRes.code, JSON.stringify(adjacentRes)).toBe(23)
      expect(JSON.parse(adjacentRes.stdout.trim())).toEqual(['adjacent'])
      await rm(adjacentNode, { force: true })

      // Multi-line prompt through claude.cmd also reaches cli.js under Restricted without touching claude.ps1.
      await rm(join(root, 'claude.ps1'), { force: true })
      await writeFile(join(root, 'claude.cmd'), '@echo cut %*\r\n')
      const cmdJsRes = await runUnderPolicy(
        'Restricted',
        `claude ${quotePowerShellLiteral(PROMPT)}`
      )
      expect(cmdJsRes.code, JSON.stringify(cmdJsRes)).toBe(23)
      expect(JSON.parse(cmdJsRes.stdout.trim())).toEqual([PROMPT])

      // 3) Custom non-npm claude.ps1 (no @anthropic-ai/claude-code beside it) runs unchanged.
      await rm(join(root, 'claude.cmd'), { force: true })
      await rm(join(root, 'node_modules'), { recursive: true, force: true })
      await writeFile(
        join(root, 'claude.ps1'),
        "Write-Output ('custom:' + ($args -join '|')); exit 7\r\n"
      )
      const customRes = await runUnderPolicy('Bypass', "claude 'one' 'two'")
      expect(customRes.code, JSON.stringify(customRes)).toBe(7)
      expect(customRes.stdout.trim()).toBe('custom:one|two')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }
)
