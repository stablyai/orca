import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  CODEX_REMOTE_VIEWER_SSH_CONNECTION,
  REMOTE_VIEWER_CLIPBOARD_ENV
} from '../../../clipboard/remote-viewer-clipboard-env'
import {
  CODEX_KITTY_WINDOW_ID,
  ORCA_IMAGE_PROTOCOL_ENV,
  ORCA_IMAGE_PROTOCOL_VALUE
} from '../../../terminal/images/terminal-image-protocol'
import {
  restoreCodexShellFunctionBinary,
  routeCodexLaunchThroughShellFunction
} from '../../../agent-launch/startup/codex-shell-function-launch'
import {
  CODEX_SHELL_FUNCTION_BINARY_ENV,
  getFishCodexShellLaunchPreflight,
  getPosixCodexShellLaunchPreflight,
  getPowerShellCodexShellLaunchPreflight
} from './codex-shell-function'

function resolvePosixTool(name: string): string | null {
  if (process.platform === 'win32') {
    return null
  }
  const result = spawnSync('/bin/sh', ['-c', 'command -v "$1"', 'sh', name], {
    encoding: 'utf8'
  })
  const resolved = result.status === 0 ? result.stdout.trim() : ''
  return resolved.startsWith('/') ? resolved : null
}

const bashPath = resolvePosixTool('bash')
const zshPath = resolvePosixTool('zsh')
const fishPath = resolvePosixTool('fish')

function writeFakeCodex(
  filePath: string,
  label: string,
  captureFile: string,
  supportsNoDaemon: boolean
): void {
  writeFileSync(
    filePath,
    [
      '#!/bin/sh',
      `if [ "\${1:-}" = "--help" ]; then ${supportsNoDaemon ? 'printf "Usage: codex --no-daemon\\n"' : 'printf "Usage: codex\\n"'}; exit 0; fi`,
      '{',
      `  printf "BIN=${label}\\n"`,
      `  printf "SSH=%s\\n" "\${SSH_CONNECTION-<unset>}"`,
      `  printf "KITTY=%s\\n" "\${KITTY_WINDOW_ID-<unset>}"`,
      `  printf "TARGET=%s\\n" "\${${CODEX_SHELL_FUNCTION_BINARY_ENV}-<unset>}"`,
      '  for a in "$@"; do printf "ARG=%s\\n" "$a"; done',
      `} >> "${captureFile}"`
    ].join('\n')
  )
  chmodSync(filePath, 0o755)
}

function runPosixFullPathCheck(shellPath: string, shellArgs: string[], shellMode = ''): void {
  const root = mkdtempSync(join(tmpdir(), 'orca-codex-full-path-'))
  try {
    const customDir = join(root, 'custom codex dir')
    const pathBinDir = join(root, 'path-bin')
    mkdirSync(customDir, { recursive: true })
    mkdirSync(pathBinDir, { recursive: true })
    const captureFile = join(root, 'capture')
    const fullPathCodex = join(customDir, 'codex')
    writeFakeCodex(fullPathCodex, 'FULL', captureFile, true)

    // 1) codex NOT on PATH: function is still defined for ORCA_CODEX_BINARY, sets SSH_CONNECTION and KITTY_WINDOW_ID,
    // probes --no-daemon against the full-path binary, and consumes ORCA_CODEX_BINARY without leaking it.
    const noPathScript = [
      shellMode,
      'set -eu',
      getPosixCodexShellLaunchPreflight(),
      'codex --profile work "hello world"',
      'printf "AFTER_SSH=%s\\n" "${SSH_CONNECTION-<unset>}"',
      'printf "AFTER_KITTY=%s\\n" "${KITTY_WINDOW_ID-<unset>}"',
      `printf "AFTER_TARGET=%s\\n" "\${${CODEX_SHELL_FUNCTION_BINARY_ENV}-<unset>}"`
    ].join('\n')
    const noPathRun = spawnSync(shellPath, [...shellArgs, noPathScript], {
      env: {
        HOME: root,
        PATH: '/usr/bin:/bin',
        ORCA_PANE_KEY: 'pane-1',
        [REMOTE_VIEWER_CLIPBOARD_ENV]: '1',
        [ORCA_IMAGE_PROTOCOL_ENV]: ORCA_IMAGE_PROTOCOL_VALUE,
        [CODEX_SHELL_FUNCTION_BINARY_ENV]: fullPathCodex
      },
      encoding: 'utf8'
    })
    expect(noPathRun.stderr).toBe('')
    expect(noPathRun.status).toBe(0)
    expect(noPathRun.stdout).toBe(
      ['AFTER_SSH=<unset>', 'AFTER_KITTY=<unset>', 'AFTER_TARGET=<unset>', ''].join('\n')
    )
    expect(readFileSync(captureFile, 'utf8')).toBe(
      [
        'BIN=FULL',
        `SSH=${CODEX_REMOTE_VIEWER_SSH_CONNECTION}`,
        `KITTY=${CODEX_KITTY_WINDOW_ID}`,
        'TARGET=<unset>',
        'ARG=--no-daemon',
        'ARG=-c',
        "ARG=shell_environment_policy.set.SSH_CONNECTION=''",
        'ARG=-c',
        "ARG=shell_environment_policy.set.ORCA_PANE_KEY='pane-1'",
        'ARG=--profile',
        'ARG=work',
        'ARG=hello world',
        ''
      ].join('\n')
    )

    // 2) Another codex IS on PATH: first launch uses ORCA_CODEX_BINARY (supports --no-daemon),
    // subsequent manual `codex` falls back to PATH binary (does not support --no-daemon).
    rmSync(captureFile, { force: true })
    writeFakeCodex(join(pathBinDir, 'codex'), 'PATH', captureFile, false)
    const bothScript = [
      shellMode,
      getPosixCodexShellLaunchPreflight(),
      'codex --first',
      'codex --second'
    ].join('\n')
    const bothRun = spawnSync(shellPath, [...shellArgs, bothScript], {
      env: {
        HOME: root,
        PATH: `${pathBinDir}:/usr/bin:/bin`,
        [REMOTE_VIEWER_CLIPBOARD_ENV]: '1',
        [CODEX_SHELL_FUNCTION_BINARY_ENV]: fullPathCodex
      },
      encoding: 'utf8'
    })
    expect(bothRun.stderr).toBe('')
    expect(bothRun.status).toBe(0)
    expect(readFileSync(captureFile, 'utf8')).toBe(
      [
        'BIN=FULL',
        `SSH=${CODEX_REMOTE_VIEWER_SSH_CONNECTION}`,
        'KITTY=<unset>',
        'TARGET=<unset>',
        'ARG=--no-daemon',
        'ARG=-c',
        "ARG=shell_environment_policy.set.SSH_CONNECTION=''",
        'ARG=--first',
        'BIN=PATH',
        `SSH=${CODEX_REMOTE_VIEWER_SSH_CONNECTION}`,
        'KITTY=<unset>',
        'TARGET=<unset>',
        'ARG=-c',
        "ARG=shell_environment_policy.set.SSH_CONNECTION=''",
        'ARG=--second',
        ''
      ].join('\n')
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

describe('routeCodexLaunchThroughShellFunction', () => {
  it('routes POSIX full-path Codex commands (including spaces, args, and prefixes) through codex', () => {
    expect(
      routeCodexLaunchThroughShellFunction(
        "'/opt/my codex/bin/codex' --profile work 'fix bug'",
        'posix'
      )
    ).toEqual({
      binary: '/opt/my codex/bin/codex',
      command: "codex --profile work 'fix bug'"
    })
    expect(
      routeCodexLaunchThroughShellFunction(
        "cd '/tmp/my repo' && '/opt/homebrew/bin/codex' resume abc",
        'posix'
      )
    ).toEqual({
      binary: '/opt/homebrew/bin/codex',
      command: "cd '/tmp/my repo' && codex resume abc"
    })
    expect(
      routeCodexLaunchThroughShellFunction('/c/Program\\ Files/Codex/codex.exe --model o3', 'posix')
    ).toEqual({
      binary: '/c/Program Files/Codex/codex.exe',
      command: 'codex --model o3'
    })
    expect(
      routeCodexLaunchThroughShellFunction("'/opt/homebrew/bin/codex' 'line1\nline2'", 'posix')
    ).toEqual({
      binary: '/opt/homebrew/bin/codex',
      command: "codex 'line1\nline2'"
    })
  })

  it('routes PowerShell full-path Codex commands (including & call operator, spaces, and extensions)', () => {
    expect(
      routeCodexLaunchThroughShellFunction(
        '& "C:\\Program Files\\Codex\\codex.exe" --profile work',
        'powershell'
      )
    ).toEqual({
      binary: 'C:\\Program Files\\Codex\\codex.exe',
      command: 'codex --profile work'
    })
    expect(
      routeCodexLaunchThroughShellFunction(
        "Set-Location -LiteralPath 'C:\\repo'; & 'C:\\Users\\me\\AppData\\Roaming\\npm\\codex.cmd' --model o3",
        'powershell'
      )
    ).toEqual({
      binary: 'C:\\Users\\me\\AppData\\Roaming\\npm\\codex.cmd',
      command: "Set-Location -LiteralPath 'C:\\repo'; codex --model o3"
    })
    expect(
      routeCodexLaunchThroughShellFunction('C:\\Tools\\codex.exe --profile work', 'powershell')
    ).toEqual({
      binary: 'C:\\Tools\\codex.exe',
      command: 'codex --profile work'
    })
  })

  it('leaves cmd.exe, bare codex, non-Codex binaries, wrappers, and dynamic paths untouched', () => {
    for (const [command, shell] of [
      ['"C:\\Program Files\\Codex\\codex.exe" --profile work', 'cmd'],
      ['codex --profile work', 'posix'],
      ['codex --profile work', 'powershell'],
      ['~/bin/codex --profile work', 'posix'],
      ['./codex --profile work', 'posix'],
      ['"$HOME/bin/codex" --profile work', 'posix'],
      ['"$env:LOCALAPPDATA\\codex.exe" --profile work', 'powershell'],
      ['command /opt/homebrew/bin/codex', 'posix'],
      ['exec /opt/homebrew/bin/codex', 'posix'],
      ['env -u FOO /opt/homebrew/bin/codex', 'posix'],
      ['/opt/homebrew/bin/claude --profile work', 'posix'],
      ['/opt/homebrew/bin/codex-wrapper --profile work', 'posix'],
      ['& "C:\\Program Files\\Codex\\codex.exe" --% raw', 'powershell']
    ] as const) {
      expect(routeCodexLaunchThroughShellFunction(command, shell)).toBeNull()
    }
  })

  it('restores the full PowerShell binary path for cmd.exe fallback conversion', () => {
    expect(
      restoreCodexShellFunctionBinary('codex --profile work', 'C:\\Program Files\\Codex\\codex.exe')
    ).toBe("& 'C:\\Program Files\\Codex\\codex.exe' --profile work")
    expect(restoreCodexShellFunctionBinary('codex', "C:\\O'Brien\\codex.exe")).toBe(
      "& 'C:\\O''Brien\\codex.exe'"
    )
    expect(restoreCodexShellFunctionBinary('claude --help', 'C:\\codex.exe')).toBe('claude --help')
  })
})

describe('codex shell function full-path execution', () => {
  it.skipIf(!bashPath)('runs full-path codex through the bash shell function', () => {
    runPosixFullPathCheck(bashPath!, ['--noprofile', '--norc', '-c'])
  })

  it.skipIf(!zshPath)('runs full-path codex through the zsh shell function', () => {
    runPosixFullPathCheck(zshPath!, ['-f', '-c'], 'setopt warn_create_global')
  })

  it.skipIf(!fishPath)('runs full-path codex through the fish shell function', () => {
    const root = mkdtempSync(join(tmpdir(), 'orca-codex-fish-full-path-'))
    try {
      const customDir = join(root, 'custom codex dir')
      mkdirSync(customDir, { recursive: true })
      const captureFile = join(root, 'capture')
      const fullPathCodex = join(customDir, 'codex')
      writeFakeCodex(fullPathCodex, 'FULL', captureFile, true)

      const script = [
        getFishCodexShellLaunchPreflight(),
        'codex --profile work "hello world"',
        'printf "AFTER_SSH=%s\\n" (set -q SSH_CONNECTION; and echo $SSH_CONNECTION; or echo "<unset>")',
        `printf "AFTER_TARGET=%s\\n" (set -q ${CODEX_SHELL_FUNCTION_BINARY_ENV}; and echo $${CODEX_SHELL_FUNCTION_BINARY_ENV}; or echo "<unset>")`
      ].join('\n')
      const run = spawnSync(fishPath!, ['--no-config', '-c', script], {
        env: {
          HOME: root,
          PATH: '/usr/bin:/bin',
          [REMOTE_VIEWER_CLIPBOARD_ENV]: '1',
          [ORCA_IMAGE_PROTOCOL_ENV]: ORCA_IMAGE_PROTOCOL_VALUE,
          [CODEX_SHELL_FUNCTION_BINARY_ENV]: fullPathCodex
        },
        encoding: 'utf8'
      })
      expect(run.stderr).toBe('')
      expect(run.status).toBe(0)
      expect(run.stdout).toBe(['AFTER_SSH=<unset>', 'AFTER_TARGET=<unset>', ''].join('\n'))
      expect(readFileSync(captureFile, 'utf8')).toContain(
        `SSH=${CODEX_REMOTE_VIEWER_SSH_CONNECTION}`
      )
      expect(readFileSync(captureFile, 'utf8')).toContain('TARGET=<unset>')
      expect(readFileSync(captureFile, 'utf8')).toContain('ARG=--no-daemon')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('emits one-shot ORCA_CODEX_BINARY target handling for fish and PowerShell', () => {
    const fish = getFishCodexShellLaunchPreflight()
    expect(fish).toContain(
      `if test "$__orca_codex_type" = file; or begin; test -z "$__orca_codex_type"; and test -n "$${CODEX_SHELL_FUNCTION_BINARY_ENV}"; end`
    )
    expect(fish).toContain(`set -e ${CODEX_SHELL_FUNCTION_BINARY_ENV}`)
    expect(fish).toContain('command "$__orca_codex_target" $argv')

    const ps = getPowerShellCodexShellLaunchPreflight()
    expect(ps).toContain(`$env:${CODEX_SHELL_FUNCTION_BINARY_ENV}`)
    expect(ps).toContain(`Remove-Item Env:${CODEX_SHELL_FUNCTION_BINARY_ENV} -ea 0`)
    expect(ps).toContain("if ($e -like '*.ps1')")
  })
})
