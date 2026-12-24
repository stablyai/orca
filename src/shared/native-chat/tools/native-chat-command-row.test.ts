import { describe, expect, it } from 'vitest'
import { nativeChatCommandRow } from './native-chat-command-row'
import { nativeChatLoneRunCommand } from './native-chat-tool-run-sentence'

const words = (input: unknown, name = 'Bash') => nativeChatCommandRow(name, input)?.text

describe('nativeChatCommandRow', () => {
  it("says the agent's description, else what the command runs", () => {
    const command = 'cd /repo; TOOL="${TOOL:-make}"; "$TOOL" web'
    expect(nativeChatCommandRow('Bash', { command, description: ' Build the\n web app ' })).toEqual(
      { text: 'Build the web app', described: true, command, detail: command }
    )
    expect(nativeChatCommandRow('Bash', { command })).toEqual({
      text: 'TOOL="${TOOL:-make}"; "$TOOL" web',
      described: false,
      command,
      detail: command
    })
    expect(nativeChatCommandRow('Bash', { command: 'git status' })?.detail).toBeNull()
  })

  it('drops only a description that is empty, not text, or the command again', () => {
    const command = 'cd /repo && make'
    for (const description of ['', '  ', 7, null, 'cd /repo  && make', '`cd /repo && make`']) {
      expect(words({ command, description })).toBe('make')
    }
    for (const description of ['Install deps; build', 'Run `pnpm test`', '.env check']) {
      expect(words({ command, description })).toBe(description)
    }
  })

  it('keeps the command around a shell run inside another program', () => {
    // Why: `docker exec web /bin/sh` was read as one shell path, hiding the container from details and Find.
    const command = "docker exec web /bin/sh -c 'npm test'"
    expect(nativeChatCommandRow('Bash', { command, description: 'Run tests' })).toMatchObject({
      command,
      detail: command
    })
  })

  it('never strips code that runs', () => {
    for (const command of [
      'cd "$(evil | sh)" && ls',
      'cd "/a`evil`" && ls',
      'cd <(evil) && ls',
      'cd =(evil) && ls',
      'cd (evil); ls',
      'cd "a"(evil); ls',
      'cd /tmp/x>/etc/evil && ls',
      'cd /a || evil; ls',
      'cd /a & evil && ls',
      'TOKEN=$(evil) ls',
      'PATH=/evil:$PATH npm test',
      'set -e; evil',
      'set -- $(evil)\nls',
      'set -e $(evil)\nls',
      '# note \\\nevil\nls'
    ]) {
      expect(words({ command }), command).toContain('evil')
    }
  })

  it.each([
    ['cd /tmp/demo\necho start\nrm -rf build', 'echo start …'],
    ['# check status\r\ngit status', 'git status'],
    ['set -euo pipefail\ncd "/a b"\nrm -rf x', 'rm -rf x'],
    ["cat <<'EOF'\nbody\nEOF", "cat <<'EOF' …"],
    ['cd /repo && \\\n  pnpm build \\\r\n  --filter web', 'pnpm build --filter web'],
    ['echo a \\\n\nrm -rf b', 'echo a …'],
    ['pnpm build && cd dist && ls', 'pnpm build && cd dist && ls'],
    ['cd "C:\\Program Files (x86)\\app" && npm test', 'npm test'],
    ['cd /repo', 'cd /repo'],
    ['cd\nmake', 'cd …'],
    ['# only a note', '# only a note'],
    ['cd /repo\n# note', 'cd /repo …'],
    ['X=1', 'X=1']
  ])('shows the first real line of %j, and that more follow', (command, expected) => {
    expect(words({ command })).toBe(expected)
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
