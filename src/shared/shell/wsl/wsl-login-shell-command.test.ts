import { execFileSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import {
  buildWslCapturedLoginShellCommand,
  buildWslExecArgs,
  buildWslInteractiveLoginShellCommand
} from './wsl-login-shell-command'

const WSL_TEST_COMMAND_TIMEOUT_MS = 10_000
let wslShAvailable: boolean | null = null

function canRunWslSh(): boolean {
  if (process.platform !== 'win32') {
    return false
  }
  if (wslShAvailable !== null) {
    return wslShAvailable
  }
  try {
    execFileSync('wsl.exe', ['--exec', 'sh', '-lc', 'true'], {
      timeout: WSL_TEST_COMMAND_TIMEOUT_MS
    })
    wslShAvailable = true
  } catch {
    wslShAvailable = false
  }
  return wslShAvailable
}

describe('wsl login shell command helpers', () => {
  it('preserves user command variables across the Windows-to-WSL argv boundary', () => {
    if (!canRunWslSh()) {
      return
    }

    // Fence interactive rc/motd stdout before comparing command output byte-for-byte.
    const captured = buildWslCapturedLoginShellCommand('orca_value=ok; printf "<%s>" "$orca_value"')

    expect(
      captured.readStdout(
        execFileSync('wsl.exe', buildWslExecArgs(undefined, ['sh', '-lc', captured.command]), {
          encoding: 'utf8',
          timeout: WSL_TEST_COMMAND_TIMEOUT_MS
        })
      )
    ).toBe('<ok>')
  }, 30_000)

  // These measured cases distinguish --exec from --, which expands guest $name references before execution.
  it.each([
    ['awk field reference', ['sh', '-c', `echo 'a b' | awk '{print $2}'`], 'b\n'],
    ['literal escaped dollar', ['sh', '-c', `printf '[%s]' "\\$HOME"`], '[$HOME]'],
    ['single-quoted dollar', ['sh', '-c', `printf '[%s]' '$PATH'`], '[$PATH]'],
    // The old preprocessor erased $1 in wslUncDirectoryExistsAsync and made existing directories appear missing.
    ['positional argument', ['sh', '-c', 'printf "[%s]" "$1"', 'sh', 'ARG'], '[ARG]'],
    ['shell local', ['sh', '-c', 'x=hi; printf "[%s]" "$x"'], '[hi]']
  ])(
    'passes %s to the guest byte-for-byte',
    (_name, shellArgs, expected) => {
      if (!canRunWslSh()) {
        return
      }

      expect(
        execFileSync('wsl.exe', buildWslExecArgs(undefined, shellArgs), {
          encoding: 'utf8',
          timeout: WSL_TEST_COMMAND_TIMEOUT_MS
        })
      ).toBe(expected)
    },
    30_000
  )

  describe('captured login shell', () => {
    it.skipIf(!canRunWslSh())(
      'propagates the payload exit status to the caller',
      () => {
        // Run the shell to prove exit 2 survives the fence; statPath maps it to ENOENT.
        const captured = buildWslCapturedLoginShellCommand('printf partial; exit 2')

        let status: number | undefined
        try {
          execFileSync('wsl.exe', buildWslExecArgs(undefined, ['sh', '-lc', captured.command]), {
            encoding: 'utf8',
            timeout: WSL_TEST_COMMAND_TIMEOUT_MS,
            stdio: ['pipe', 'pipe', 'pipe']
          })
        } catch (error) {
          status = (error as { status?: number }).status
        }

        expect(status).toBe(2)
      },
      30_000
    )
  })

  describe('interactive login shell', () => {
    it.skipIf(!canRunWslSh())(
      'clears ORCA_HISTFILE before launching non-zsh shells so it does not leak to children',
      () => {
        const script = [
          "getent() { printf '%s\\n' 'orca:x:1000:1000::/tmp:/bin/sh'; }",
          buildWslInteractiveLoginShellCommand()
        ].join('\n')
        const output = execFileSync('wsl.exe', buildWslExecArgs(undefined, ['sh', '-c', script]), {
          input: 'printf "HIST=[%s]|ORCA=[%s]\\n" "$HISTFILE" "${ORCA_HISTFILE-unset}"\nexit\n',
          encoding: 'utf8',
          timeout: WSL_TEST_COMMAND_TIMEOUT_MS,
          env: {
            ...process.env,
            HISTFILE: '/tmp/orca-hist-test',
            ORCA_HISTFILE: '/tmp/orca-hist-test',
            WSLENV: 'HISTFILE/u:ORCA_HISTFILE/u'
          }
        })
        expect(output).toContain('ORCA=[unset]')
      },
      30_000
    )
  })
})
