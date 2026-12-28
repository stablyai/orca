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
  CLAUDE_PERMISSION_HOOK_PLUGIN_DIR_ENV,
  CLAUDE_VALUE_OPTIONS_FILE
} from '../../../agent-hook-listener/providers/claude/claude-hook-plugin'
import { agentRequiredValueOptions } from '../../../agent-session/options/launch/agent-session-option-agent-args'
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

  // A bypass launch with the variable on must go without; any other launch without it loses its approvals.
  inShells(
    'load the approval hook in $shell unless the skip variable really applies',
    ({ path, fn }) => {
      if (!path) {
        return
      }
      const root = mkdtempSync(join(tmpdir(), 'orca-claude-approval-hook-'))
      try {
        const name = 'CLAUDE_CODE_EVEN_MORE_DANGEROUSLY_SKIP_PERMISSIONS'
        const plugin = join(root, 'orca-permission-hooks')
        const status = join(root, 'orca-status-hooks')
        const settings = join(root, '.claude', 'settings.json')
        for (const dir of ['bin', '.claude', 'orca-permission-hooks/hooks', 'project/.claude']) {
          mkdirSync(join(root, dir), { recursive: true })
        }
        const published = join(plugin, 'hooks', 'hooks.json')
        writeFileSync(published, '{}')
        writeFileSync(
          join(plugin, CLAUDE_VALUE_OPTIONS_FILE),
          `${agentRequiredValueOptions('claude').join('\n')}\n`
        )
        writeFileSync(
          join(root, 'bin', 'claude'),
          `#!/bin/sh\necho "\${CLAUDE_CODE_PLUGIN_DIRS-none}|\${${name}-unset}"\n`
        )
        chmodSync(join(root, 'bin', 'claude'), 0o755)
        const run = (
          args = '',
          env: Record<string, string> = { [name]: '1' },
          folder = 'project',
          options = ''
        ): string =>
          spawnSync(path, ['-c', `${fn}\n${options}\nclaude ${args}`], {
            cwd: join(root, folder),
            env: {
              HOME: root,
              PATH: `${join(root, 'bin')}:/usr/bin:/bin`,
              [CLAUDE_HOOK_PLUGIN_DIR_ENV]: status,
              [CLAUDE_PERMISSION_HOOK_PLUGIN_DIR_ENV]: plugin,
              ...env
            },
            encoding: 'utf8'
          }).stdout.trim()
        const write = (permissions: object, hooks: object = {}): void =>
          writeFileSync(
            settings,
            JSON.stringify(
              { permissions, hooks: { Stop: [{ hooks: [orcaHook] }], ...hooks } },
              null,
              2
            )
          )
        const bypasses = [
          '--dangerously-skip-permissions',
          '--permission-mode bypassPermissions',
          '--permission-mode=bypassPermissions fix',
          '--permission-mode plan --dangerously-skip-permissions',
          '--resume abc --dangerously-skip-permissions',
          '--resume --dangerously-skip-permissions',
          '--append-system-prompt -- --dangerously-skip-permissions'
        ]

        write({ allow: ['Bash(echo bypassPermissions)'] })
        for (const args of bypasses) {
          expect(run(args), args).toBe('none|1')
          expect(run(args, {}), args).toBe(`${plugin}|unset`)
          expect(run(args, { [name]: 'false' }), args).toBe(`${plugin}|false`)
          // Root, a team policy or `0` in Orca's settings; rc files may export the variable again.
          const marked = { [name]: '1', [CLAUDE_KEEP_PERMISSION_HOOK_ENV]: '1' }
          expect(run(args, marked), args).toBe(`${plugin}|`)
        }
        for (const args of [
          '',
          "'explain --permission-mode bypassPermissions and --dangerously-skip-permissions'",
          '-- --dangerously-skip-permissions',
          '--settings ./bypassPermissions.json',
          '--allow-dangerously-skip-permissions',
          '--permission-mode bypassPermissions --permission-mode plan',
          '--permission-mode plan --append-system-prompt "--dangerously-skip-permissions"',
          '--resume abc --model --dangerously-skip-permissions',
          '-n --permission-mode bypassPermissions',
          '--resume abc'
        ]) {
          expect(run(args), args).toBe(`${plugin}|1`)
          const preloaded = { [name]: '1', CLAUDE_CODE_PLUGIN_DIRS: `/a:${plugin}` }
          expect(run(args, preloaded), args).toBe(`/a:${plugin}|1`)
        }
        const loaded = { CLAUDE_CODE_PLUGIN_DIRS: `/a:${plugin}:/b` }
        expect(run('', loaded)).toBe(`/a:${plugin}:/b|unset`)
        for (const value of ['true', 'YES', 'On']) {
          expect(run(bypasses[0], { ...loaded, [name]: value })).toBe(`/a:/b|${value}`)
        }

        // Anyone's approval hook turns the variable off by itself; giving up Orca's too gains nothing.
        const notify = [{ matcher: 'Write', hooks: [{ type: 'command', command: '/x/notify.sh' }] }]
        write({}, { PermissionRequest: notify })
        expect(run(bypasses[0])).toBe(`${plugin}|1`)
        write({}, { PermissionRequest: [] })
        expect(run(bypasses[0])).toBe('none|1')
        for (const file of ['settings.json', 'settings.local.json']) {
          const project = join(root, 'project', '.claude', file)
          writeFileSync(project, JSON.stringify({ hooks: { PermissionRequest: notify } }))
          expect(run(bypasses[0]), file).toBe(`${plugin}|1`)
          rmSync(project)
        }

        // Claude 2.1.358's own answer for each of these rules.
        for (const [rules, applies] of [
          [{ deny: ['WebFetch(domain:a.com)', 'Read(./.env)'] }, false],
          [{ ask: ['Bash(git push:*)'] }, false],
          [{ deny: ['Edit'], ask: [] }, false],
          [{ deny: ['Skill(a "]" \\)', 'B*'] }, false],
          [{ ask: ['*'] }, false],
          [{ disableBypassPermissionsMode: 'disable' }, false],
          [{ blockReadsOutsideWorkingDirectories: true }, false],
          [{ allow: ['Read(./.env)', 'Bash'], deny: ['Write(./x)', 'mcp__*', 'Bash()'] }, true],
          [{ deny: ['Skill(say "Read")'], disableBypassPermissionsMode: 'no' }, true],
          [{ blockReadsOutsideWorkingDirectories: false }, true]
        ] as const) {
          write(rules)
          const expected = applies ? 'none|1' : `${plugin}|1`
          expect(run(bypasses[0]), JSON.stringify(rules)).toBe(expected)
          if (!path.endsWith('fish')) {
            const strict = run(bypasses[0], undefined, undefined, 'set -e; set -o pipefail')
            expect(strict, JSON.stringify(rules)).toBe(expected)
          }
        }

        // Claude takes both project files from its start folder, and the local one from the main checkout too.
        write({})
        const git = (...args: string[]): void =>
          expect(
            spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.t', ...args], {
              cwd: join(root, 'repo')
            }).status
          ).toBe(0)
        mkdirSync(join(root, 'repo', 'sub'), { recursive: true })
        git('init', '-q')
        git('commit', '-q', '--allow-empty', '-m', 'x')
        git('worktree', 'add', '-q', join(root, 'linked'))
        mkdirSync(join(root, 'linked', 'sub'))
        for (const [file, readFrom, unreadFrom] of [
          ['repo/.claude/settings.local.json', ['repo', 'repo/sub', 'linked', 'linked/sub'], []],
          ['repo/.claude/settings.json', ['repo'], ['repo/sub', 'linked']],
          ['linked/.claude/settings.local.json', ['linked'], ['linked/sub', 'repo']]
        ] as const) {
          mkdirSync(join(root, file, '..'), { recursive: true })
          writeFileSync(join(root, file), '{"permissions": {"deny": ["Read(./.env)"]}}')
          for (const folder of readFrom) {
            expect(run(bypasses[0], undefined, folder), `${file} ${folder}`).toBe(`${plugin}|1`)
          }
          for (const folder of unreadFrom) {
            expect(run(bypasses[0], undefined, folder), `${file} ${folder}`).toBe('none|1')
          }
          rmSync(join(root, file))
        }

        write({ defaultMode: 'bypassPermissions' })
        expect(run()).toBe('none|1')
        expect(run('--permission-mode plan')).toBe(`${plugin}|1`)

        // A folder without Orca's hooks gets the status plugin; two copies would hold two approvals.
        writeFileSync(settings, '{}')
        mkdirSync(join(status, 'hooks'), { recursive: true })
        const statusHooks = join(status, 'hooks', 'hooks.json')
        writeFileSync(statusHooks, '{"hooks":{"PermissionRequest":[]}}')
        expect(run('', { CLAUDE_CODE_PLUGIN_DIRS: plugin })).toBe(`${status}|unset`)
        writeFileSync(statusHooks, '{"hooks":{"Stop":[]}}')
        expect(run('', {})).toBe(`${status}:${plugin}|unset`)

        write({})
        rmSync(published)
        expect(run('', {})).toBe('none|unset')
      } finally {
        rmSync(root, { recursive: true, force: true })
      }
    }
  )
})
