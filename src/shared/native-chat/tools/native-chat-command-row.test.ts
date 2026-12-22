import { describe, expect, it } from 'vitest'
import { nativeChatCommandRow } from './native-chat-command-row'
import { nativeChatLoneRunCommand } from './native-chat-tool-run-sentence'

const words = (input: unknown, name = 'Bash') => nativeChatCommandRow(name, input)?.text

describe('nativeChatCommandRow', () => {
  it("says the agent's description, else what the command runs", () => {
    const command = 'cd /repo; TOOL="${TOOL:-make}"; "$TOOL" web'
    expect(nativeChatCommandRow('Bash', { command, description: ' Build the\n web app ' })).toEqual(
      {
        text: 'Build the web app',
        described: true,
        command,
        detail: command
      }
    )
    expect(nativeChatCommandRow('Bash', { command })).toEqual({
      text: '"$TOOL" web',
      described: false,
      command,
      detail: command
    })
    expect(nativeChatCommandRow('Bash', { command: 'git status' })?.detail).toBeNull()
    const cutWhenNarrow = 'pnpm test --filter scheduling --reporter verbose'
    expect(nativeChatCommandRow('Bash', { command: cutWhenNarrow })?.detail).toBe(cutWhenNarrow)
  })

  it('ignores a description that is empty, not text, or a command', () => {
    for (const description of ['', '  ', 7, null, 'cd /repo && make']) {
      expect(words({ command: 'cd /repo && make', description })).toBe('make')
    }
  })

  it('unwraps the shell before cutting, however long the cd', () => {
    const cd = `cd /${'long-folder/'.repeat(20)}repo`
    expect(words({ command: `${cd} && make web` })).toBe('make web')
    expect(words({ command: `/bin/zsh -lc '${cd} && make web'` })).toBe('make web')
    expect(words({ command: String.raw`pwsh.exe -Command 'cd C:\repo; npm test'` }, 'shell')).toBe(
      'npm test'
    )
  })

  it('bounds a huge command or description without splitting a character', () => {
    expect(words({ command: 'x'.repeat(100_000) })).toBe(`${'x'.repeat(400)}…`)
    expect(words({ command: 'ls', description: `${'a'.repeat(399)}😀 end` })).toBe(
      `${'a'.repeat(399)}…`
    )
  })

  it('has no row without a command', () => {
    expect(nativeChatCommandRow('Bash', { command: ' ', description: 'Build' })).toBeNull()
  })
})

it('names only a run that is one shell call', () => {
  const call = (name: string, input: unknown) => ({ type: 'tool-call' as const, name, input })
  const make = call('Bash', { command: 'cd /repo && make' })
  expect(nativeChatLoneRunCommand([make])?.text).toBe('make')
  expect(nativeChatLoneRunCommand([make, make])).toBeNull()
  expect(nativeChatLoneRunCommand([call('Read', { file_path: '/repo/a.ts' })])).toBeNull()
  expect(nativeChatLoneRunCommand([call('apply_patch', '*** Begin Patch')])).toBeNull()
})
