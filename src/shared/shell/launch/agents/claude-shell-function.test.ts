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
  it('strips only Orca plugin dirs for refused accounts and restores them when switching back to allowed', async () => {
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
      const resEmpty = spawnSync('bash', ['-c', script], {
        encoding: 'utf8',
        env: {
          PATH: `${binDir}:${process.env.PATH ?? '/usr/bin:/bin'}`,
          HOME: root,
          ORCA_CLAUDE_PROFILE_POINTER: pointer,
          ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR: viewDir,
          [CLAUDE_REFUSED_CONFIG_DIRS_ENV]: refused,
          CLAUDE_CODE_PLUGIN_DIRS: `${viewDir}/`
        }
      })
      expect(resEmpty.status, resEmpty.stderr).toBe(0)
      expect(resEmpty.stdout.trim().split('\n')).toEqual([
        'PLUGINS=|SET=',
        `PLUGINS=${viewDir}/|SET=yes`
      ])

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
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('normalizes Windows/Git Bash separators and drive letters when matching refused accounts', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-claude-gitbash-norm-'))
    try {
      const binDir = await setupFakeClaude(root)
      const script = `${getPosixClaudeShellFunction()}\nclaude\n`

      for (const account of [
        'C:/Users/Dev/refused',
        'C:\\Users\\Dev\\refused\\',
        '/c/Users/Dev/refused///'
      ]) {
        const res = spawnSync('bash', ['-c', script], {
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
        expect(res.stdout.trim(), account).toBe('PLUGINS=C:\\User\\keep|SET=yes')
      }
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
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
