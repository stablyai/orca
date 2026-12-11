import { describe, expect, it } from 'vitest'
import { resolveWindowShortcutAction } from './window-shortcut-policy'

describe('workspace floating panel toggle shortcut', () => {
  it('resolves Cmd+Option+J when macOS Option composes the letter', () => {
    expect(
      resolveWindowShortcutAction(
        { code: 'KeyJ', key: '∆', meta: true, control: false, alt: true, shift: false },
        'darwin'
      )
    ).toEqual({ type: 'toggleWorktreeFloatingPanel' })
  })

  it('still resolves Ctrl+Alt+J while a terminal owns focus under terminal-first', () => {
    expect(
      resolveWindowShortcutAction(
        { code: 'KeyJ', key: 'j', meta: false, control: true, alt: true, shift: false },
        'linux',
        undefined,
        { context: 'terminal', terminalShortcutPolicy: 'terminal-first' }
      )
    ).toEqual({ type: 'toggleWorktreeFloatingPanel' })
  })
})
