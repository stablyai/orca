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
import { createSequencedSetupAgentCommands } from '../../../agent-launch/startup/setup-agent-sequencing'
import {
  CODEX_SHELL_FUNCTION_BINARY_ENV,
  CODEX_SHELL_FUNCTION_HELPER_NAME,
  getFishCodexShellLaunchPreflight,
  getPosixCodexShellLaunchPreflight,
  getPowerShellCodexShellLaunchPreflight
} from './codex-shell-function'

function resolvePosixTool(name: string): string | null {
  if (process.platform === 'win32') {
    return null
  }
  const result = spawnSync('/bin/sh', ['-c', 'command -v "$1"', 'sh', name], { encoding: 'utf8' })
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

    // 1) codex NOT on PATH: helper runs ORCA_CODEX_BINARY with scoped SSH/KITTY and consumes target env.
    const noPathScript = [
      shellMode,
      'set -eu',
      getPosixCodexShellLaunchPreflight(),
      `${CODEX_SHELL_FUNCTION_HELPER_NAME} --profile work "hello world"`,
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

    // 2) User defines BOTH a `codex()` function AND `alias codex=...`: full-path launch runs the
    // configured binary via Orca's helper while keeping both user definitions intact.
    rmSync(captureFile, { force: true })
    writeFakeCodex(join(pathBinDir, 'codex'), 'PATH', captureFile, false)
    const expandAliases = shellPath.endsWith('bash') ? 'shopt -s expand_aliases' : ''
    const shadowedScript = [
      shellMode,
      expandAliases,
      'codex() { printf "USER_FN:%s\\n" "$*"; }',
      'alias codex="printf \'USER_ALIAS:%s\\n\'"',
      getPosixCodexShellLaunchPreflight(),
      `${CODEX_SHELL_FUNCTION_HELPER_NAME} --first`,
      `printf "AFTER_TARGET=%s\\n" "\${${CODEX_SHELL_FUNCTION_BINARY_ENV}-<unset>}"`,
      "eval 'codex arg1'",
      'unalias codex',
      "eval 'codex arg2'"
    ].join('\n')
    const shadowedRun = spawnSync(shellPath, [...shellArgs, shadowedScript], {
      env: {
        HOME: root,
        PATH: `${pathBinDir}:/usr/bin:/bin`,
        [REMOTE_VIEWER_CLIPBOARD_ENV]: '1',
        [CODEX_SHELL_FUNCTION_BINARY_ENV]: fullPathCodex
      },
      encoding: 'utf8'
    })
    expect(shadowedRun.stderr).toBe('')
    expect(shadowedRun.status).toBe(0)
    expect(shadowedRun.stdout).toBe(
      ['AFTER_TARGET=<unset>', 'USER_ALIAS:arg1', 'USER_FN:arg2', ''].join('\n')
    )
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
        ''
      ].join('\n')
    )

    // 3) No user shadow: first launch uses helper + ORCA_CODEX_BINARY, manual `codex` falls back to PATH.
    rmSync(captureFile, { force: true })
    const bothScript = [
      shellMode,
      getPosixCodexShellLaunchPreflight(),
      `${CODEX_SHELL_FUNCTION_HELPER_NAME} --first`,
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

function runPosixSequencedParentCleanlinessCheck(
  shellPath: string,
  shellArgs: string[],
  shellMode = ''
): void {
  const root = mkdtempSync(join(tmpdir(), 'orca-codex-seq-parent-'))
  try {
    const customDir = join(root, 'custom codex dir')
    const pathBinDir = join(root, 'path-bin')
    mkdirSync(customDir, { recursive: true })
    mkdirSync(pathBinDir, { recursive: true })
    const captureFile = join(root, 'capture')
    const fullPathCodex = join(customDir, 'codex')
    writeFakeCodex(fullPathCodex, 'FULL', captureFile, true)
    writeFakeCodex(join(pathBinDir, 'codex'), 'PATH', captureFile, false)

    for (const setupExitCode of [0, 1] as const) {
      rmSync(captureFile, { force: true })
      const runner = join(root, `setup-${setupExitCode}.sh`)
      writeFileSync(runner, `exit ${setupExitCode}\n`)
      chmodSync(runner, 0o755)
      const routed = routeCodexLaunchThroughShellFunction(
        `'${fullPathCodex}' --from-setup`,
        'posix',
        { inlineBinaryEnv: true }
      )
      expect(routed).not.toBeNull()
      const sequenced = createSequencedSetupAgentCommands({
        runnerScriptPath: runner,
        startupCommand: routed!.command,
        launchAgent: 'codex',
        platform: 'posix'
      })
      const setupRun = spawnSync(bashPath!, ['-c', sequenced.setupCommand], {
        env: { HOME: root, PATH: `${pathBinDir}:/usr/bin:/bin`, ...sequenced.setupEnv },
        encoding: 'utf8'
      })
      expect(setupRun.status).toBe(setupExitCode)

      // Parent shell runs the sequenced child and then runs manual `codex`; ORCA_CODEX_BINARY stays unset.
      const parentScript = [
        shellMode,
        getPosixCodexShellLaunchPreflight(),
        `${sequenced.startupCommand} || true`,
        `printf "PARENT_TARGET=%s\\n" "\${${CODEX_SHELL_FUNCTION_BINARY_ENV}-<unset>}"`,
        'codex --manual'
      ].join('\n')
      const parentRun = spawnSync(shellPath, [...shellArgs, parentScript], {
        env: {
          HOME: root,
          PATH: `${pathBinDir}:/usr/bin:/bin`,
          [REMOTE_VIEWER_CLIPBOARD_ENV]: '1',
          ...sequenced.startupEnv
        },
        encoding: 'utf8'
      })
      expect(parentRun.status).toBe(0)
      expect(parentRun.stdout).toBe('PARENT_TARGET=<unset>\n')
      const capture = readFileSync(captureFile, 'utf8')
      if (setupExitCode === 0) {
        expect(capture).toContain('BIN=FULL\n')
        expect(capture).toContain('ARG=--from-setup\n')
      } else {
        expect(capture).not.toContain('BIN=FULL\n')
      }
      expect(capture).toContain('BIN=PATH\n')
      expect(capture).toContain('ARG=--manual\n')
      expect(capture).not.toContain(`TARGET=${fullPathCodex}`)
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

describe('routeCodexLaunchThroughShellFunction', () => {
  it('routes POSIX full-path Codex commands through __orca_codex_launch (and inline env for sequenced)', () => {
    expect(
      routeCodexLaunchThroughShellFunction(
        "'/opt/my codex/bin/codex' --profile work 'fix bug'",
        'posix'
      )
    ).toEqual({
      binary: '/opt/my codex/bin/codex',
      command: `${CODEX_SHELL_FUNCTION_HELPER_NAME} --profile work 'fix bug'`
    })
    expect(
      routeCodexLaunchThroughShellFunction(
        "cd '/tmp/my repo' && '/opt/homebrew/bin/codex' resume abc",
        'posix'
      )
    ).toEqual({
      binary: '/opt/homebrew/bin/codex',
      command: `cd '/tmp/my repo' && ${CODEX_SHELL_FUNCTION_HELPER_NAME} resume abc`
    })
    expect(
      routeCodexLaunchThroughShellFunction("cd '/tmp/env' && FOO=env /opt/custom/codex", 'posix')
    ).toEqual({
      binary: '/opt/custom/codex',
      command: `cd '/tmp/env' && FOO=env ${CODEX_SHELL_FUNCTION_HELPER_NAME}`
    })
    expect(
      routeCodexLaunchThroughShellFunction('/c/Program\\ Files/Codex/codex.exe --model o3', 'posix')
    ).toEqual({
      binary: '/c/Program Files/Codex/codex.exe',
      command: `${CODEX_SHELL_FUNCTION_HELPER_NAME} --model o3`
    })
    expect(
      routeCodexLaunchThroughShellFunction("'/opt/my codex/codex' --profile work", 'posix', {
        inlineBinaryEnv: true
      })
    ).toEqual({
      binary: '/opt/my codex/codex',
      command: `${CODEX_SHELL_FUNCTION_BINARY_ENV}='/opt/my codex/codex' ${CODEX_SHELL_FUNCTION_HELPER_NAME} --profile work`
    })
  })

  it('routes PowerShell full-path Codex commands (including & call operator, spaces, and inline env)', () => {
    expect(
      routeCodexLaunchThroughShellFunction(
        '& "C:\\Program Files\\Codex\\codex.exe" --profile work',
        'powershell'
      )
    ).toEqual({
      binary: 'C:\\Program Files\\Codex\\codex.exe',
      command: `${CODEX_SHELL_FUNCTION_HELPER_NAME} --profile work`
    })
    expect(
      routeCodexLaunchThroughShellFunction(
        "Set-Location -LiteralPath 'C:\\repo'; & 'C:\\Users\\me\\AppData\\Roaming\\npm\\codex.cmd' --model o3",
        'powershell',
        { inlineBinaryEnv: true }
      )
    ).toEqual({
      binary: 'C:\\Users\\me\\AppData\\Roaming\\npm\\codex.cmd',
      command: `Set-Location -LiteralPath 'C:\\repo'; $env:${CODEX_SHELL_FUNCTION_BINARY_ENV}='C:\\Users\\me\\AppData\\Roaming\\npm\\codex.cmd'; ${CODEX_SHELL_FUNCTION_HELPER_NAME} --model o3`
    })
    expect(
      routeCodexLaunchThroughShellFunction('C:\\Tools\\codex.exe --profile work', 'powershell')
    ).toEqual({
      binary: 'C:\\Tools\\codex.exe',
      command: `${CODEX_SHELL_FUNCTION_HELPER_NAME} --profile work`
    })
  })

  it('rejects cmd.exe, bare codex, external env invocations (including assignment-prefixed), and dynamic paths', () => {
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
      ['env -u FOO BAR=x /opt/custom/codex', 'posix'],
      ['BAR=x env -u FOO /opt/custom/codex', 'posix'],
      ["cd '/tmp/repo' && BAR=x env -u FOO BAZ=y /opt/custom/codex", 'posix'],
      ['env -i /opt/custom/codex', 'posix'],
      ['/usr/bin/env -u FOO /opt/custom/codex', 'posix'],
      ['BAR=x /usr/bin/env /opt/custom/codex', 'posix'],
      ['/opt/homebrew/bin/claude --profile work', 'posix'],
      ['/opt/homebrew/bin/codex-wrapper --profile work', 'posix'],
      ['& "C:\\Program Files\\Codex\\codex.exe" --% raw', 'powershell']
    ] as const) {
      expect(routeCodexLaunchThroughShellFunction(command, shell), command).toBeNull()
    }
  })

  it('restores the configured binary for both PowerShell and POSIX fallbacks (including prefixes)', () => {
    expect(
      restoreCodexShellFunctionBinary(
        `${CODEX_SHELL_FUNCTION_HELPER_NAME} --profile work`,
        'C:\\Program Files\\Codex\\codex.exe',
        'powershell'
      )
    ).toBe("& 'C:\\Program Files\\Codex\\codex.exe' --profile work")
    expect(
      restoreCodexShellFunctionBinary(
        CODEX_SHELL_FUNCTION_HELPER_NAME,
        "C:\\O'Brien\\codex.exe",
        'powershell'
      )
    ).toBe("& 'C:\\O''Brien\\codex.exe'")
    expect(
      restoreCodexShellFunctionBinary(
        `cd '/tmp/my repo' && ${CODEX_SHELL_FUNCTION_HELPER_NAME} --profile work`,
        '/opt/my codex/codex',
        'posix'
      )
    ).toBe("cd '/tmp/my repo' && '/opt/my codex/codex' --profile work")
    expect(restoreCodexShellFunctionBinary('claude --help', 'C:\\codex.exe', 'powershell')).toBe(
      'claude --help'
    )
  })
})

describe('codex shell function full-path execution', () => {
  it.skipIf(!bashPath)('runs full-path codex in bash even with user codex function + alias', () => {
    runPosixFullPathCheck(bashPath!, ['--noprofile', '--norc', '-c'])
  })

  it.skipIf(!zshPath)('runs full-path codex in zsh even with user codex function + alias', () => {
    runPosixFullPathCheck(zshPath!, ['-f', '-c'], 'setopt warn_create_global')
  })

  it.skipIf(!bashPath)(
    'keeps parent bash ORCA_CODEX_BINARY unset after sequenced setup success and failure',
    () => {
      runPosixSequencedParentCleanlinessCheck(bashPath!, ['--noprofile', '--norc', '-c'])
    }
  )

  it.skipIf(!zshPath || !bashPath)(
    'keeps parent zsh ORCA_CODEX_BINARY unset after sequenced setup success and failure',
    () => {
      runPosixSequencedParentCleanlinessCheck(zshPath!, ['-f', '-c'], 'setopt warn_create_global')
    }
  )

  it.skipIf(!fishPath)('runs full-path codex through the fish helper function', () => {
    const root = mkdtempSync(join(tmpdir(), 'orca-codex-fish-full-path-'))
    try {
      const customDir = join(root, 'custom codex dir')
      mkdirSync(customDir, { recursive: true })
      const captureFile = join(root, 'capture')
      const fullPathCodex = join(customDir, 'codex')
      writeFakeCodex(fullPathCodex, 'FULL', captureFile, true)

      const script = [
        'function codex; echo "USER_FISH:$argv"; end',
        getFishCodexShellLaunchPreflight(),
        `${CODEX_SHELL_FUNCTION_HELPER_NAME} --profile work "hello world"`,
        'codex manual',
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
      expect(run.stdout).toBe(
        ['USER_FISH:manual', 'AFTER_SSH=<unset>', 'AFTER_TARGET=<unset>', ''].join('\n')
      )
      expect(readFileSync(captureFile, 'utf8')).toContain(
        `SSH=${CODEX_REMOTE_VIEWER_SSH_CONNECTION}`
      )
      expect(readFileSync(captureFile, 'utf8')).toContain('TARGET=<unset>')
      expect(readFileSync(captureFile, 'utf8')).toContain('ARG=--no-daemon')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('emits unconditional helper + guarded codex delegation for fish and PowerShell', () => {
    const fish = getFishCodexShellLaunchPreflight()
    expect(fish).toContain(`function ${CODEX_SHELL_FUNCTION_HELPER_NAME}`)
    expect(fish).toContain(`set -e ${CODEX_SHELL_FUNCTION_BINARY_ENV}`)
    expect(fish).toContain(
      `if test "$__orca_codex_type" = file\n  function codex\n    ${CODEX_SHELL_FUNCTION_HELPER_NAME} $argv\n  end\nend`
    )

    const ps = getPowerShellCodexShellLaunchPreflight()
    expect(ps).toContain(`function Global:${CODEX_SHELL_FUNCTION_HELPER_NAME} {`)
    expect(ps).toContain(`Remove-Item Env:${CODEX_SHELL_FUNCTION_BINARY_ENV} -ea 0`)
    expect(ps).toContain(
      'if (Get-Command codex -ea 0 | Select-Object -First 1 | Where-Object CommandType -in Application, ExternalScript)'
    )
    expect(ps).toContain(`${CODEX_SHELL_FUNCTION_HELPER_NAME} @args`)
  })
})
