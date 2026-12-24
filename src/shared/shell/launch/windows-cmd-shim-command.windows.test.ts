import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { cmdShimmedCommand } from './windows-cmd-shim-command'

describe('cmdShimmedCommand', () => {
  it('escapes a special character only where cmd reads it outside quotes', () => {
    expect(
      cmdShimmedCommand(
        {
          command: 'npx',
          args: ['a&b', 'c & d', '{"k":"x&y"}&calc', '5" & up', 'e&f', '6" (x) "']
        },
        'win32'
      )
    ).toEqual({
      command: 'cmd',
      args: ['/c', 'npx', 'a^^^&b', 'c & d', '{"k":"x^^^&y"}&calc', '5" ^^^& up', 'e&f', '6" (x) "']
    })
  })

  it.skipIf(process.platform !== 'win32')(
    'hands a real batch shim the exact arguments and runs nothing else',
    () => {
      const root = mkdtempSync(join(tmpdir(), 'orca-cmd-shim-'))
      try {
        writeFileSync(join(root, 'echo.cjs'), 'console.log(JSON.stringify(process.argv.slice(2)))')
        writeFileSync(
          join(root, 'npx.cmd'),
          `@ECHO off\r\n"${process.execPath}" "%~dp0echo.cjs" %*\r\n`
        )
        const args = [
          '{"url":"https://x/?a=1&echo injected>marker&b=2"}',
          '{"q":"a|b (c) <d>","r":"^"}',
          '5" & up',
          'e&f %OS%',
          'C:\\dir\\" & x',
          'tail\\ a\\',
          '',
          '100%^&|'
        ]
        const shimmed = cmdShimmedCommand({ command: 'npx', args }, 'win32')
        const result = spawnSync(shimmed.command, shimmed.args, { cwd: root, encoding: 'utf8' })

        expect(JSON.parse(result.stdout)).toEqual(args)
        expect(existsSync(join(root, 'marker'))).toBe(false)
      } finally {
        rmSync(root, { recursive: true, force: true })
      }
    }
  )
})
