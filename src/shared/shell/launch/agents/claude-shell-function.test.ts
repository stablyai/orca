import { spawnSync } from 'node:child_process'
import {
  chmodSync,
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

function runManagedLaunchCheck(shellPath: string, shellArgs: string[]): void {
  const root = mkdtempSync(join(tmpdir(), 'orca-claude-shell-fn-'))
  try {
    const binDir = join(root, 'bin')
    mkdirSync(binDir)
    for (const tool of ['cat', 'env', 'mkdir']) {
      const toolPath = resolvePosixTool(tool)
      expect(toolPath).not.toBeNull()
      symlinkSync(toolPath!, join(binDir, tool))
    }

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

    const fnSource = getPosixClaudeShellFunction()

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

    // 2) Active set -e with no user env() function must succeed cleanly with empty stderr
    rmSync(captureFile, { force: true })
    const errexitRun = spawnSync(
      shellPath,
      [
        ...shellArgs,
        ['set -e', fnSource, 'claude --ok', 'printf "AFTER_ERREXIT=ok\\n"'].join('\n')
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
    expect(errexitRun.stdout).toBe('AFTER_ERREXIT=ok\n')
    expect(readFileSync(captureFile, 'utf8')).toBe(
      [`CONFIG=${managedHome}`, `INJECTED=${managedHome}`, 'OAUTH=<unset>', 'ARG=--ok', ''].join(
        '\n'
      )
    )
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
})
