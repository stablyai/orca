import { spawnSync } from 'node:child_process'
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  CLAUDE_HOOK_PLUGIN_DIR_ENV,
  CLAUDE_REFUSED_CONFIG_DIRS_ENV
} from '../../../agent-hook-listener/providers/claude/claude-hook-plugin'
import { getFishClaudeShellFunction, getPosixClaudeShellFunction } from './claude-shell-function'

const isPosix = process.platform !== 'win32'
const hasBash = isPosix && spawnSync('bash', ['-c', 'exit 0']).status === 0
const hasBash4 =
  hasBash && spawnSync('bash', ['-c', '[ "${BASH_VERSINFO[0]:-0}" -ge 4 ]']).status === 0
const hasZsh = isPosix && spawnSync('zsh', ['-c', 'exit 0']).status === 0
const hasFish = isPosix && spawnSync('fish', ['-c', 'exit 0']).status === 0

async function setupFakeClaude(root: string): Promise<string> {
  const binDir = join(root, 'bin')
  const claudePath = join(binDir, 'claude')
  await mkdir(binDir, { recursive: true })
  await writeFile(
    claudePath,
    '#!/bin/sh\nprintf "PLUGINS=%s|SET=%s\\n" "${CLAUDE_CODE_PLUGIN_DIRS:-}" "${CLAUDE_CODE_PLUGIN_DIRS+yes}"\n'
  )
  await chmod(claudePath, 0o755)
  return binDir
}

describe.skipIf(!hasBash)('POSIX claude wrapper passive refusal handling', () => {
  it('strips only Orca plugin dirs for refused accounts, handles System default, and restores on allowed', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-claude-posix-refusal-'))
    try {
      const binDir = await setupFakeClaude(root)
      const pointer = join(root, 'pointer')
      const refused = join(root, 'acct-refused')
      const allowed = join(root, 'acct-allowed')
      const viewDir = join(root, 'orca-view')
      const hookDir = join(root, 'orca-hook')
      const userDir = join(root, 'user-plugin')

      await writeFile(pointer, refused)
      const script = [
        getPosixClaudeShellFunction(),
        'claude',
        `printf '%s' '${allowed}' > '${pointer}'`,
        'claude'
      ].join('\n')

      const res = spawnSync('bash', ['-c', script], {
        encoding: 'utf8',
        env: {
          PATH: `${binDir}:${process.env.PATH ?? '/usr/bin:/bin'}`,
          HOME: root,
          ORCA_CLAUDE_PROFILE_POINTER: pointer,
          ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR: viewDir,
          [CLAUDE_HOOK_PLUGIN_DIR_ENV]: hookDir,
          [CLAUDE_REFUSED_CONFIG_DIRS_ENV]: `${refused}///`,
          CLAUDE_CODE_PLUGIN_DIRS: `${userDir}:${viewDir}///:${hookDir}/`
        }
      })
      expect(res.status, res.stderr).toBe(0)
      expect(res.stdout.trim().split('\n')).toEqual([
        `PLUGINS=${userDir}|SET=yes`,
        `PLUGINS=${userDir}:${viewDir}///:${hookDir}/|SET=yes`
      ])

      // Pane spawned on refused account (view dir omitted at spawn): switching to allowed restores view dir.
      await writeFile(pointer, refused)
      const resRestored = spawnSync('bash', ['-c', script], {
        encoding: 'utf8',
        env: {
          PATH: `${binDir}:${process.env.PATH ?? '/usr/bin:/bin'}`,
          HOME: root,
          ORCA_CLAUDE_PROFILE_POINTER: pointer,
          ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR: viewDir,
          [CLAUDE_REFUSED_CONFIG_DIRS_ENV]: refused,
          CLAUDE_CODE_PLUGIN_DIRS: userDir
        }
      })
      expect(resRestored.status, resRestored.stderr).toBe(0)
      expect(resRestored.stdout.trim().split('\n')).toEqual([
        `PLUGINS=${userDir}|SET=yes`,
        `PLUGINS=${userDir}:${viewDir}|SET=yes`
      ])

      // Switching pointer to System default checks $HOME/.claude, not stale spawn-time ORCA_CLAUDE_CONFIG_DIR.
      await writeFile(pointer, '')
      const resDefault = spawnSync('bash', ['-c', `${getPosixClaudeShellFunction()}\nclaude\n`], {
        encoding: 'utf8',
        env: {
          PATH: `${binDir}:${process.env.PATH ?? '/usr/bin:/bin'}`,
          HOME: root,
          ORCA_CLAUDE_PROFILE_POINTER: pointer,
          ORCA_CLAUDE_CONFIG_DIR: allowed,
          ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR: viewDir,
          [CLAUDE_REFUSED_CONFIG_DIRS_ENV]: join(root, '.claude'),
          CLAUDE_CODE_PLUGIN_DIRS: `${userDir}:${viewDir}`
        }
      })
      expect(resDefault.status, resDefault.stderr).toBe(0)
      expect(resDefault.stdout.trim()).toBe(`PLUGINS=${userDir}|SET=yes`)

      // Multi-entry POSIX refused list stays case-sensitive (colon separator must not trigger Windows mode).
      const resCase = spawnSync('bash', ['-c', `${getPosixClaudeShellFunction()}\nclaude\n`], {
        encoding: 'utf8',
        env: {
          PATH: `${binDir}:${process.env.PATH ?? '/usr/bin:/bin'}`,
          HOME: root,
          CLAUDE_CONFIG_DIR: '/tmp/Work',
          ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR: viewDir,
          [CLAUDE_REFUSED_CONFIG_DIRS_ENV]: '/tmp/work:/tmp/other',
          CLAUDE_CODE_PLUGIN_DIRS: viewDir
        }
      })
      expect(resCase.status, resCase.stderr).toBe(0)
      expect(resCase.stdout.trim()).toBe(`PLUGINS=${viewDir}|SET=yes`)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it.skipIf(!hasBash4 && !hasZsh)(
    'normalizes Windows/Git Bash separators and drive letters with zero external tr subprocesses',
    async () => {
      const root = await mkdtemp(join(tmpdir(), 'orca-claude-gitbash-norm-'))
      try {
        const binDir = await setupFakeClaude(root)
        const trShim = join(binDir, 'tr')
        await writeFile(trShim, '#!/bin/sh\necho "UNEXPECTED_TR_SUBPROCESS" >&2\nexit 99\n')
        await chmod(trShim, 0o755)

        const shell = hasBash4 ? 'bash' : 'zsh'
        const script = `${getPosixClaudeShellFunction()}\nclaude\n`

        for (const account of [
          'C:/Users/Dev/refused',
          'C:\\Users\\Dev\\refused\\',
          '/c/Users/Dev/refused///'
        ]) {
          const res = spawnSync(shell, ['-c', script], {
            encoding: 'utf8',
            env: {
              PATH: `${binDir}:${process.env.PATH ?? '/usr/bin:/bin'}`,
              HOME: root,
              CLAUDE_CONFIG_DIR: account,
              ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR: 'C:\\Orca\\view',
              [CLAUDE_REFUSED_CONFIG_DIRS_ENV]: '/c/Users/Dev/refused',
              CLAUDE_CODE_PLUGIN_DIRS: 'C:\\User\\keep;C:/Orca/view///'
            }
          })
          expect(res.status, `${account}: ${res.stderr}`).toBe(0)
          expect(res.stderr).not.toContain('UNEXPECTED_TR_SUBPROCESS')
          expect(res.stdout.trim(), account).toBe('PLUGINS=C:\\User\\keep|SET=yes')
        }
      } finally {
        await rm(root, { recursive: true, force: true })
      }
    }
  )

  it.skipIf(!hasZsh)(
    'produces clean stdout in zsh without leaking local loop variables',
    async () => {
      const root = await mkdtemp(join(tmpdir(), 'orca-claude-zsh-clean-'))
      try {
        const binDir = await setupFakeClaude(root)
        const viewDir = join(root, 'orca-view')
        const refused = join(root, 'acct-refused')
        const allowed = join(root, 'acct-allowed')

        for (const [acct, expected] of [
          [refused, 'PLUGINS=|SET='],
          [allowed, `PLUGINS=${viewDir}|SET=yes`]
        ] as const) {
          const res = spawnSync('zsh', ['-f', '-c', `${getPosixClaudeShellFunction()}\nclaude\n`], {
            encoding: 'utf8',
            env: {
              PATH: `${binDir}:${process.env.PATH ?? '/usr/bin:/bin'}`,
              HOME: root,
              CLAUDE_CONFIG_DIR: acct,
              ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR: viewDir,
              [CLAUDE_REFUSED_CONFIG_DIRS_ENV]: refused,
              CLAUDE_CODE_PLUGIN_DIRS: viewDir
            }
          })
          expect(res.status, res.stderr).toBe(0)
          expect(res.stdout.trim()).toBe(expected)
        }
      } finally {
        await rm(root, { recursive: true, force: true })
      }
    }
  )
})

describe.skipIf(!hasFish)('Fish claude wrapper passive refusal handling', () => {
  it('strips only Orca plugin dirs for refused accounts and restores them on allowed accounts', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-claude-fish-refusal-'))
    try {
      const binDir = await setupFakeClaude(root)
      const pointer = join(root, 'pointer')
      const refused = join(root, 'acct-refused')
      const allowed = join(root, 'acct-allowed')
      const viewDir = join(root, 'orca-view')
      const userDir = join(root, 'user-plugin')

      await writeFile(pointer, refused)
      const script = [
        getFishClaudeShellFunction(),
        'claude',
        `printf '%s' '${allowed}' > '${pointer}'`,
        'claude'
      ].join('\n')

      const res = spawnSync('fish', ['--no-config', '-c', script], {
        encoding: 'utf8',
        env: {
          PATH: `${binDir}:${process.env.PATH ?? '/usr/bin:/bin'}`,
          HOME: root,
          ORCA_CLAUDE_PROFILE_POINTER: pointer,
          ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR: viewDir,
          [CLAUDE_REFUSED_CONFIG_DIRS_ENV]: `${refused}/`,
          CLAUDE_CODE_PLUGIN_DIRS: `${userDir}:${viewDir}///`
        }
      })
      expect(res.status, res.stderr).toBe(0)
      expect(res.stdout.trim().split('\n')).toEqual([
        `PLUGINS=${userDir}|SET=yes`,
        `PLUGINS=${userDir}:${viewDir}///|SET=yes`
      ])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
