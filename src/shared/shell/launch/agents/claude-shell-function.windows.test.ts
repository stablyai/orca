import { spawnSync } from 'node:child_process'
import { copyFile, link, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { expect, it } from 'vitest'
import { runProcess } from '@orca/process-host'
import {
  CLAUDE_HOOK_PLUGIN_DIR_ENV,
  CLAUDE_KEEP_PERMISSION_HOOK_ENV,
  CLAUDE_PERMISSION_HOOK_PLUGIN_DIR_ENV,
  CLAUDE_PERMISSION_LAUNCH_SCRIPT,
  CLAUDE_VALUE_OPTIONS_FILE
} from '../../../agent-hook-listener/providers/claude/claude-hook-plugin'
import { agentRequiredValueOptions } from '../../../agent-session/options/launch/agent-session-option-agent-args'
import { quotePowerShellLiteral } from '../powershell-native-argument'
import { getPowerShellClaudePermissionScript } from './claude-shell-function'
import { getPowerShellAgentWrappers } from './powershell-agent-wrappers'

const NPM_SHIM = `@ECHO off\r\n"%~dp0\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe" %*\r\n`
const PROMPT = 'first line\nsecond "quoted words" line\nC:\\last\\'

function isAvailable(powershell: string): boolean {
  const probe = spawnSync(powershell, ['-NoProfile', '-Command', 'exit 0'], { windowsHide: true })
  return probe.status === 0
}

// Why native: only a real batch file ends its arguments at the first newline.
it.skipIf(process.platform !== 'win32').each(['powershell.exe', 'pwsh.exe'])(
  'never hands %s a multi-line prompt cut by a claude.cmd shim',
  async (powershell) => {
    if (!isAvailable(powershell)) {
      return
    }
    const root = await mkdtemp(join(tmpdir(), 'orca npm claude '))
    try {
      const bin = join(root, 'node_modules', '@anthropic-ai', 'claude-code', 'bin')
      const claude = join(bin, 'claude.exe')
      const capture = join(root, 'capture.js')
      await mkdir(bin, { recursive: true })
      await link(process.execPath, claude).catch(() => copyFile(process.execPath, claude))
      await writeFile(capture, 'console.log(JSON.stringify(process.argv.slice(2)))')
      await writeFile(join(root, 'claude.cmd'), NPM_SHIM)
      const run = () =>
        runProcess({
          program: powershell,
          args: [
            '-NoProfile',
            '-NonInteractive',
            '-Command',
            [
              `$env:PATH = ${quotePowerShellLiteral(`${root};`)} + $env:PATH`,
              getPowerShellAgentWrappers(),
              `claude ${quotePowerShellLiteral(capture)} ${quotePowerShellLiteral(PROMPT)}`,
              'exit $LASTEXITCODE'
            ].join('\n')
          ],
          cwd: root,
          env: {
            ...Object.fromEntries(
              Object.entries(process.env).filter(([key]) => !key.startsWith('ORCA_'))
            ),
            [CLAUDE_HOOK_PLUGIN_DIR_ENV]: join(root, 'plugin')
          }
        })

      const delivered = await run()
      expect(delivered.code, JSON.stringify(delivered)).toBe(0)
      expect(JSON.parse(delivered.stdout)).toEqual([PROMPT])

      // A batch file that wraps something else is refused, not run with half the prompt.
      await rm(join(root, 'node_modules'), { recursive: true })
      await writeFile(join(root, 'claude.cmd'), '@echo ran %*\r\n')
      const refused = await run()
      expect(refused.code, JSON.stringify(refused)).toBe(1)
      expect(refused.stdout).not.toContain('ran')
      expect(refused.stderr).toContain('multi-line prompt')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }
)

// A bypass launch with the variable on must go without; any other launch without it loses its approvals.
it.each(['powershell.exe', 'pwsh'])(
  'loads the approval hook in %s unless the skip variable really applies',
  async (powershell) => {
    if (!isAvailable(powershell)) {
      return
    }
    const root = await mkdtemp(join(tmpdir(), 'orca claude approval '))
    try {
      const name = 'CLAUDE_CODE_EVEN_MORE_DANGEROUSLY_SKIP_PERMISSIONS'
      const plugin = join(root, 'orca-permission-hooks')
      const status = join(root, 'orca-status-hooks')
      const [asks, bypasses, bare, notifies, empty, denies, allows, locked] = [
        'asks',
        'bypasses',
        'bare',
        'notifies',
        'empty',
        'denies',
        'allows',
        'locked'
      ].map((dir) => join(root, dir))
      const hook = { hooks: [{ type: 'command', command: '/h/.orca/agent-hooks/claude-hook.sh' }] }
      const settings = (defaultMode: string, hooks: object = {}, rules: object = {}) =>
        JSON.stringify(
          { permissions: { defaultMode, ...rules }, hooks: { Stop: [hook], ...hooks } },
          null,
          2
        )
      const denyRead = { deny: ['WebFetch(domain:a.com "]")', 'Read(./.env)'] }
      const notify = [{ matcher: 'Write', hooks: [{ type: 'command', command: '/x/notify.sh' }] }]
      for (const [path, content] of [
        [join(plugin, 'hooks', 'hooks.json'), '{}'],
        [join(plugin, CLAUDE_VALUE_OPTIONS_FILE), agentRequiredValueOptions('claude').join('\n')],
        [join(plugin, CLAUDE_PERMISSION_LAUNCH_SCRIPT), getPowerShellClaudePermissionScript()],
        [join(status, 'hooks', 'hooks.json'), '{"hooks":{"PermissionRequest":[]}}'],
        [join(asks, 'settings.json'), settings('plan')],
        [join(bypasses, 'settings.json'), settings('bypassPermissions')],
        [join(bare, 'settings.json'), '{}'],
        [join(notifies, 'settings.json'), settings('plan', { PermissionRequest: notify })],
        [join(empty, 'settings.json'), settings('plan', { PermissionRequest: [] })],
        [join(denies, 'settings.json'), settings('plan', {}, denyRead)],
        [
          join(allows, 'settings.json'),
          settings('plan', {}, { allow: ['Read'], deny: ['Write(./x)', 'Bash()'] })
        ],
        [
          join(locked, 'settings.json'),
          settings('plan', {}, { disableBypassPermissionsMode: 'disable' })
        ],
        [join(root, 'repo', 'sub', 'file'), ''],
        [
          join(root, 'repo', '.claude', 'settings.local.json'),
          JSON.stringify({ permissions: denyRead })
        ],
        [
          join(root, 'project', '.claude', 'settings.local.json'),
          JSON.stringify({ hooks: { PermissionRequest: notify } })
        ],
        [join(root, 'claude.ps1'), `"$env:CLAUDE_CODE_PLUGIN_DIRS|$env:${name}"`]
      ]) {
        await mkdir(join(path, '..'), { recursive: true })
        await writeFile(path, content)
      }
      const cases = [
        [asks, '1', '--dangerously-skip-permissions', '', '|1'],
        [asks, 'true', '--permission-mode bypassPermissions', '', '|true'],
        [asks, '1', '--permission-mode=bypassPermissions fix', '', '|1'],
        [asks, '1', '--dangerously-skip-permissions', '1', `${plugin}|`],
        [asks, '0', '--dangerously-skip-permissions', '', `${plugin}|0`],
        [asks, '1', '', '', `${plugin}|1`],
        [asks, '1', "'why --dangerously-skip-permissions?'", '', `${plugin}|1`],
        [asks, '1', "'--' --dangerously-skip-permissions", '', `${plugin}|1`],
        [asks, '1', '--settings ./bypassPermissions.json', '', `${plugin}|1`],
        [asks, '1', '--allow-dangerously-skip-permissions', '', `${plugin}|1`],
        [
          asks,
          '1',
          '--permission-mode plan --append-system-prompt "--dangerously-skip-permissions"',
          '',
          `${plugin}|1`
        ],
        [asks, '1', '--resume abc --model --dangerously-skip-permissions', '', `${plugin}|1`],
        [asks, '1', '-n --permission-mode bypassPermissions', '', `${plugin}|1`],
        [asks, '1', '--resume abc', '', `${plugin}|1`],
        [asks, '1', '--resume abc --dangerously-skip-permissions', '', '|1'],
        [asks, '1', "--append-system-prompt '--' --dangerously-skip-permissions", '', '|1'],
        // Anyone's approval hook turns the variable off by itself; giving up Orca's too gains nothing.
        [notifies, '1', '--dangerously-skip-permissions', '', `${plugin}|1`],
        [empty, '1', '--dangerously-skip-permissions', '', '|1'],
        [denies, '1', '--dangerously-skip-permissions', '', `${plugin}|1`],
        [allows, '1', '--dangerously-skip-permissions', '', '|1'],
        [locked, '1', '--dangerously-skip-permissions', '', `${plugin}|1`],
        // On Windows Claude takes the local file from its start folder only.
        [
          asks,
          '1',
          '--dangerously-skip-permissions',
          '',
          process.platform === 'win32' ? '|1' : `${plugin}|1`,
          'repo/sub'
        ],
        [bypasses, '1', '', '', '|1'],
        [bypasses, '1', '--permission-mode plan', '', `${plugin}|1`],
        // Two copies would hold two approvals.
        [bare, '', '', '', `${status}|`],
        [asks, '1', '--dangerously-skip-permissions', '', `${plugin}|1`, 'project']
      ]
      await runProcess({ program: 'git', args: ['init', '-q', join(root, 'repo')], cwd: root })
      const ran = await runProcess({
        program: powershell,
        args: [
          '-NoProfile',
          '-NonInteractive',
          '-ExecutionPolicy',
          'Bypass',
          '-Command',
          [
            `$env:PATH = ${quotePowerShellLiteral(root + delimiter)} + $env:PATH`,
            getPowerShellAgentWrappers(),
            ...cases.map(([config, value, args, keep, , folder = '.']) =>
              [
                `Set-Location -LiteralPath ${quotePowerShellLiteral(join(root, folder))}`,
                `$env:CLAUDE_CONFIG_DIR = ${quotePowerShellLiteral(config)}`,
                `$env:${name} = '${value}'`,
                `$env:${CLAUDE_KEEP_PERMISSION_HOOK_ENV} = '${keep}'`,
                `claude ${args}`
              ].join('; ')
            )
          ].join('\n')
        ],
        cwd: root,
        env: {
          ...Object.fromEntries(
            Object.entries(process.env).filter(([key]) => !/^(?:ORCA_|CLAUDE)/.test(key))
          ),
          [CLAUDE_HOOK_PLUGIN_DIR_ENV]: status,
          [CLAUDE_PERMISSION_HOOK_PLUGIN_DIR_ENV]: plugin
        }
      })
      expect(ran.stdout.trim().split(/\r?\n/), ran.stderr).toEqual(
        cases.map(([, , , , expected]) => expected)
      )
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }
)
