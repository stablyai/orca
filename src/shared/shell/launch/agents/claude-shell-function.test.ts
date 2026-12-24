import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { getPosixClaudeShellFunction } from './claude-shell-function'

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

it.skipIf(!bashPath || !zshPath)(
  'keeps a pane on its account after the pointer changes and refuses a missing pinned home',
  () => {
    const root = mkdtempSync(join(tmpdir(), 'orca-claude-pin-'))
    try {
      const bin = join(root, 'bin')
      const accountA = join(root, 'account-a')
      const accountB = join(root, 'account-b')
      const pointer = join(root, 'pointer')
      for (const dir of [bin, accountA, accountB]) {
        mkdirSync(dir)
      }
      const claude = join(bin, 'claude')
      writeFileSync(
        claude,
        '#!/bin/sh\nprintf "%s|%s|%s" "$CLAUDE_CONFIG_DIR" "${CLAUDE_CODE_OAUTH_TOKEN-unset}" "$1"\n'
      )
      chmodSync(claude, 0o755)
      writeFileSync(pointer, accountB)
      for (const shell of [bashPath!, zshPath!]) {
        const env = {
          ...process.env,
          PATH: `${bin}:${process.env.PATH}`,
          ORCA_CLAUDE_PROFILE_POINTER: pointer,
          ORCA_CLAUDE_PINNED_CONFIG_DIR: accountA,
          CLAUDE_CONFIG_DIR: accountB,
          CLAUDE_CODE_OAUTH_TOKEN: 'ambient'
        }
        const run = (home: string) =>
          spawnSync(shell, ['-c', `${getPosixClaudeShellFunction()}\nclaude "arg with spaces"`], {
            env: { ...env, ORCA_CLAUDE_PINNED_CONFIG_DIR: home },
            encoding: 'utf8'
          })
        expect(run(accountA)).toMatchObject({
          status: 0,
          stdout: `${accountA}|unset|arg with spaces`,
          stderr: ''
        })
        expect(run(join(root, 'missing'))).toMatchObject({ status: 1, stdout: '', stderr: '' })
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }
)

function runManagedLaunchCheck(
  shellPath: string,
  shellArgs: string[],
  ostype = '',
  shellMode = ''
): void {
  const root = mkdtempSync(join(tmpdir(), 'orca-claude-shell-fn-'))
  try {
    const binDir = join(root, 'bin')
    mkdirSync(binDir)
    for (const tool of ['cat', 'mkdir']) {
      const toolPath = resolvePosixTool(tool)
      expect(toolPath).not.toBeNull()
      symlinkSync(toolPath!, join(binDir, tool))
    }
    const envPath = resolvePosixTool('env')
    expect(envPath).not.toBeNull()
    const envCalls = join(root, 'env-calls')
    writeFileSync(
      join(binDir, 'env'),
      `#!/bin/sh\nprintf "env\\n" >> "${envCalls}"\nexec "${envPath}" "$@"\n`
    )
    chmodSync(join(binDir, 'env'), 0o755)
    // An MSYS env.exe orphans claude.exe from the pane's process tree (#66274).
    const expectedUnlockedEnvCalls = ostype === 'msys' ? 0 : 1

    const captureFile = join(root, 'capture')
    const fakeClaude = join(binDir, 'claude')
    writeFileSync(
      fakeClaude,
      [
        '#!/bin/sh',
        '{',
        '  printf "CONFIG=%s\\n" "${CLAUDE_CONFIG_DIR-<unset>}"',
        '  printf "INJECTED=%s\\n" "${ORCA_CLAUDE_INJECTED_CONFIG_DIR-<unset>}"',
        '  printf "OAUTH=%s\\n" "${CLAUDE_CODE_OAUTH_TOKEN-<unset>}"',
        '  printf "ARG=%s\\n" "$@"',
        `} > "${captureFile}"`,
        'if [ "${1:-}" = "--ok" ]; then exit 0; fi',
        'exit 42'
      ].join('\n')
    )
    chmodSync(fakeClaude, 0o755)

    const managedHome = join(root, 'managed-home')
    const pointer = join(root, 'pointer')
    writeFileSync(pointer, `${managedHome}\n`)

    const fnSource = [shellMode, ostype && `OSTYPE=${ostype}`, getPosixClaudeShellFunction()].join(
      '\n'
    )

    // 1) Exported readonly OAuth token + decoy env() function + quoted args + exit code
    const script = [
      fnSource,
      'export CLAUDE_CODE_OAUTH_TOKEN=ambient-token',
      'readonly CLAUDE_CODE_OAUTH_TOKEN',
      // Verify the readonly token actually reaches a direct child before the wrapper strips it.
      `"${fakeClaude}" --ok`,
      `cat "${captureFile}"`,
      'env() { printf "DECOY_ENV\\n"; return 99; }',
      'rc=0',
      'claude --flag "arg with spaces" "a\'b" || rc=$?',
      'printf "RC=%s\\n" "$rc"',
      'printf "CALLER_OAUTH=%s\\n" "${CLAUDE_CODE_OAUTH_TOKEN:-<unset>}"',
      'printf "CALLER_ENV=%s\\n" "$(env)"',
      'typeset -f claude >/dev/null 2>&1 && printf "CLAUDE_FN=kept\\n"'
    ].join('\n')

    const run = spawnSync(shellPath, [...shellArgs, script], {
      env: { HOME: root, PATH: binDir, ORCA_CLAUDE_PROFILE_POINTER: pointer },
      encoding: 'utf8'
    })
    expect(run.status).toBe(0)
    expect(run.stderr).toBe('')
    expect(run.stdout).toBe(
      [
        'CONFIG=<unset>',
        'INJECTED=<unset>',
        'OAUTH=ambient-token',
        'ARG=--ok',
        'RC=42',
        'CALLER_OAUTH=ambient-token',
        'CALLER_ENV=DECOY_ENV',
        'CLAUDE_FN=kept',
        ''
      ].join('\n')
    )
    expect(readFileSync(captureFile, 'utf8')).toBe(
      [
        `CONFIG=${managedHome}`,
        `INJECTED=${managedHome}`,
        'OAUTH=<unset>',
        'ARG=--flag',
        'ARG=arg with spaces',
        "ARG=a'b",
        ''
      ].join('\n')
    )
    // A readonly token can only be stripped by env.
    expect(readFileSync(envCalls, 'utf8')).toBe('env\n')

    // 2) Active set -e with no user env() function must succeed cleanly with empty stderr
    rmSync(captureFile, { force: true })
    rmSync(envCalls, { force: true })
    const errexitRun = spawnSync(
      shellPath,
      [
        ...shellArgs,
        [
          'set -e',
          fnSource,
          'rc=0',
          'claude --ok',
          'claude --fail || rc=$?',
          'printf "AFTER_ERREXIT=%s\\n" "$rc"'
        ].join('\n')
      ],
      {
        env: {
          HOME: root,
          PATH: binDir,
          ORCA_CLAUDE_PROFILE_POINTER: pointer,
          CLAUDE_CODE_OAUTH_TOKEN: 'ambient-token'
        },
        encoding: 'utf8'
      }
    )
    expect(errexitRun.status).toBe(0)
    expect(errexitRun.stderr).toBe('')
    expect(errexitRun.stdout).toBe('AFTER_ERREXIT=42\n')
    expect(readFileSync(captureFile, 'utf8')).toBe(
      [`CONFIG=${managedHome}`, `INJECTED=${managedHome}`, 'OAUTH=<unset>', 'ARG=--fail', ''].join(
        '\n'
      )
    )
    expect(existsSync(envCalls) ? readFileSync(envCalls, 'utf8') : '').toBe(
      'env\n'.repeat(2 * expectedUnlockedEnvCalls)
    )

    // 3) A readonly config variable falls back to env instead of aborting the launch
    rmSync(captureFile, { force: true })
    rmSync(envCalls, { force: true })
    const readonlyDirRun = spawnSync(
      shellPath,
      [
        ...shellArgs,
        [fnSource, 'readonly ORCA_CLAUDE_INJECTED_CONFIG_DIR', 'claude --ok'].join('\n')
      ],
      {
        env: { HOME: root, PATH: binDir, ORCA_CLAUDE_PROFILE_POINTER: pointer },
        encoding: 'utf8'
      }
    )
    expect(readonlyDirRun.status).toBe(0)
    expect(readonlyDirRun.stderr).toBe('')
    expect(readFileSync(captureFile, 'utf8')).toBe(
      [`CONFIG=${managedHome}`, `INJECTED=${managedHome}`, 'OAUTH=<unset>', 'ARG=--ok', ''].join(
        '\n'
      )
    )
    expect(readFileSync(envCalls, 'utf8')).toBe('env\n')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

describe('getPosixClaudeShellFunction', () => {
  it.skipIf(process.platform === 'win32')(
    'launches managed profiles in bash without an external command binary and strips readonly OAuth tokens',
    () => {
      expect(bashPath).not.toBeNull()
      runManagedLaunchCheck(bashPath!, ['--noprofile', '--norc', '-c'])
    }
  )

  it.skipIf(process.platform === 'win32' || !zshPath)(
    'launches managed profiles in zsh while bypassing user env() functions and stripping readonly OAuth tokens',
    () => {
      runManagedLaunchCheck(zshPath!, ['-f', '-c'])
    }
  )

  it.skipIf(process.platform === 'win32' || !bashPath)(
    'execs claude without MSYS env in Git Bash unless a variable is readonly, also in POSIX mode',
    () => {
      runManagedLaunchCheck(bashPath!, ['--noprofile', '--norc', '-c'], 'msys')
      runManagedLaunchCheck(bashPath!, ['--noprofile', '--norc', '-c'], 'msys', 'set -o posix')
    }
  )

  it.skipIf(process.platform === 'win32' || !zshPath)(
    'execs claude without MSYS env in MSYS zsh unless a variable is readonly, also under emulate sh',
    () => {
      runManagedLaunchCheck(zshPath!, ['-f', '-c'], 'msys')
      runManagedLaunchCheck(zshPath!, ['-f', '-c'], 'msys', 'emulate sh')
    }
  )
})
