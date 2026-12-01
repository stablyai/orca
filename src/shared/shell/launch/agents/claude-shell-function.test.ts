import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { CLAUDE_HOOK_PLUGIN_DIR_ENV } from '../../../agent-hook-listener/providers/claude/claude-hook-plugin'
import { getFishClaudeShellFunction, getPosixClaudeShellFunction } from './claude-shell-function'

const root = mkdtempSync(join(tmpdir(), 'orca-claude-wrapper-'))
const bin = join(root, 'bin')
const hook = join(root, 'hook')
mkdirSync(bin)
mkdirSync(join(hook, 'hooks'), { recursive: true })
writeFileSync(join(hook, 'hooks', 'hooks.json'), '{}')
writeFileSync(join(bin, 'claude'), '#!/bin/sh\nprintf "%s\\n" "${CLAUDE_CODE_PLUGIN_DIRS-}"\n')
chmodSync(join(bin, 'claude'), 0o755)
afterAll(() => rmSync(root, { recursive: true, force: true }))

// Absolute, since the child's PATH holds only the fake claude and system tools.
const locate = (shell: string) =>
  process.platform === 'win32'
    ? ''
    : spawnSync('/bin/sh', ['-c', `command -v ${shell}`], { encoding: 'utf8' }).stdout.trim()

const shells = [
  { shell: 'bash', path: locate('bash'), wrapper: getPosixClaudeShellFunction() },
  { shell: 'zsh', path: locate('zsh'), wrapper: getPosixClaudeShellFunction() },
  { shell: 'fish', path: locate('fish'), wrapper: getFishClaudeShellFunction() }
]

describe.each(shells)('$shell claude wrapper', ({ shell, path, wrapper }) => {
  it.skipIf(!path)(
    "drops only Orca's plugins for a refused account and restores them for an allowed one",
    () => {
      const script = join(root, `wrapper.${shell}`)
      writeFileSync(script, wrapper)
      const result = spawnSync(
        path,
        [
          '-c',
          `source ${script}; CLAUDE_CONFIG_DIR=${root}/refused// claude; CLAUDE_CONFIG_DIR=${root}/allowed claude`
        ],
        {
          encoding: 'utf8',
          env: {
            PATH: `${bin}:/usr/bin:/bin`,
            HOME: root,
            CLAUDE_CODE_PLUGIN_DIRS: `/user/one:/orca/view//:/user/two`,
            ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR: '/orca/view',
            [CLAUDE_HOOK_PLUGIN_DIR_ENV]: hook,
            ORCA_CLAUDE_REFUSED_CONFIG_DIRS: `/elsewhere\n${root}/refused`
          }
        }
      )
      expect(result.stderr).toBe('')
      expect(result.stdout.trim().split('\n')).toEqual([
        '/user/one:/user/two',
        `/user/one:/orca/view//:/user/two:/orca/view:${hook}`
      ])
    }
  )
})
