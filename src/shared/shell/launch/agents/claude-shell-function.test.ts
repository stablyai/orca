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
import {
  CLAUDE_HOOK_PLUGIN_DIR_ENV,
  CLAUDE_KEEP_PERMISSION_HOOK_ENV,
  CLAUDE_PERMISSION_HOOK_PLUGIN_DIR_ENV
} from '../../../agent-hook-listener/providers/claude/claude-hook-plugin'
import { getFishClaudeShellFunction, getPosixClaudeShellFunction } from './claude-shell-function'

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
})

describe('Orca hooks in the default Claude home', () => {
  const orcaHook = { type: 'command', command: '/h/.orca/agent-hooks/claude-hook.sh' }

  const inShells = it.skipIf(process.platform === 'win32').each([
    { shell: 'bash', path: bashPath, fn: getPosixClaudeShellFunction() },
    { shell: 'zsh', path: zshPath, fn: getPosixClaudeShellFunction() },
    { shell: 'fish', path: fishPath, fn: getFishClaudeShellFunction() }
  ])

  inShells('load exactly once in $shell when another tool drops them (#16771)', ({ path, fn }) => {
    if (!path) {
      return
    }
    const root = mkdtempSync(join(tmpdir(), 'orca-claude-default-home-'))
    try {
      const plugin = join(root, 'plugin')
      const settings = join(root, '.claude', 'settings.json')
      const pointer = join(root, 'pointer')
      for (const dir of ['bin', '.claude', 'plugin/hooks']) {
        mkdirSync(join(root, dir), { recursive: true })
      }
      writeFileSync(join(plugin, 'hooks', 'hooks.json'), '{}')
      writeFileSync(pointer, '')
      writeFileSync(
        join(root, 'bin', 'claude'),
        '#!/bin/sh\necho "${CLAUDE_CODE_PLUGIN_DIRS-none}"\n'
      )
      chmodSync(join(root, 'bin', 'claude'), 0o755)
      const pluginDirs = (profilePointer: string): string =>
        spawnSync(path, ['-c', `${fn}\nclaude`], {
          env: {
            HOME: root,
            PATH: `${join(root, 'bin')}:/usr/bin:/bin`,
            [CLAUDE_HOOK_PLUGIN_DIR_ENV]: plugin,
            ORCA_CLAUDE_PROFILE_POINTER: profilePointer
          },
          encoding: 'utf8'
        }).stdout.trim()

      for (const profilePointer of ['', pointer]) {
        writeFileSync(settings, JSON.stringify({ hooks: { Stop: [{ hooks: [orcaHook] }] } }))
        expect(pluginDirs(profilePointer)).toBe('none')
        writeFileSync(settings, '{}')
        expect(pluginDirs(profilePointer)).toBe(plugin)
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  // Two copies hold two approvals; none leaves a worker's approvals unanswered; any copy disables the variable.
  inShells(
    'load the approval hook in $shell unless the skip variable is on or settings have it',
    ({ path, fn }) => {
      if (!path) {
        return
      }
      const root = mkdtempSync(join(tmpdir(), 'orca-claude-approval-hook-'))
      try {
        const name = 'CLAUDE_CODE_EVEN_MORE_DANGEROUSLY_SKIP_PERMISSIONS'
        const plugin = join(root, 'orca-permission-hooks')
        const settings = join(root, '.claude', 'settings.json')
        for (const dir of ['bin', '.claude', 'orca-permission-hooks/hooks']) {
          mkdirSync(join(root, dir), { recursive: true })
        }
        const published = join(plugin, 'hooks', 'hooks.json')
        writeFileSync(published, '{}')
        writeFileSync(
          join(root, 'bin', 'claude'),
          `#!/bin/sh\necho "\${CLAUDE_CODE_PLUGIN_DIRS-none}|\${${name}-unset}"\n`
        )
        chmodSync(join(root, 'bin', 'claude'), 0o755)
        const run = (env: Record<string, string> = {}, args = ''): string =>
          spawnSync(path, ['-c', `${fn}\nclaude ${args}`], {
            env: {
              HOME: root,
              PATH: `${join(root, 'bin')}:/usr/bin:/bin`,
              [CLAUDE_HOOK_PLUGIN_DIR_ENV]: join(root, 'unpublished'),
              [CLAUDE_PERMISSION_HOOK_PLUGIN_DIR_ENV]: plugin,
              ...env
            },
            encoding: 'utf8'
          }).stdout.trim()
        const mine = { type: 'command', command: '[ -x "$H/n.sh" ] && "$H/n.sh" || true' }
        const write = (...hooks: object[]): void =>
          writeFileSync(
            settings,
            JSON.stringify(
              { hooks: { PermissionRequest: [{ hooks }], Stop: [{ hooks: [orcaHook] }] } },
              null,
              2
            )
          )

        write(mine)
        expect(run()).toBe(`${plugin}|unset`)
        expect(run({ [name]: 'false' })).toBe(`${plugin}|false`)
        expect(run({ CLAUDE_CODE_PLUGIN_DIRS: `/a:${plugin}` })).toBe(`/a:${plugin}|unset`)
        for (const value of ['1', 'true', 'YES', 'On']) {
          expect(run({ [name]: value })).toBe(`none|${value}`)
        }
        expect(run({ [name]: '1', CLAUDE_CODE_PLUGIN_DIRS: `/a:${plugin}:/b` })).toBe('/a:/b|1')

        // Orca marks a pane whose launch asks first; rc files may turn the variable back on.
        const marked = { [name]: '1', [CLAUDE_KEEP_PERMISSION_HOOK_ENV]: '1' }
        expect(run(marked)).toBe(`${plugin}|`)
        expect(run(marked, '--dangerously-skip-permissions')).toBe('none|1')

        write(mine, orcaHook)
        expect(run()).toBe('none|unset')
        write(mine)
        rmSync(published)
        expect(run()).toBe('none|unset')
      } finally {
        rmSync(root, { recursive: true, force: true })
      }
    }
  )
})
