import { describe, expect, it } from 'vitest'
import { resolveWindowShortcutAction, getWindowShortcutActionId } from './window-shortcut-policy'
import { getEffectiveKeybindingsForAction } from './effective'
import type { KeybindingOverrides } from './types'

const ctrlDigit = (digit: number) => ({
  type: 'keyDown',
  key: String(digit),
  code: `Digit${digit}`,
  control: true
})

describe('bot.selectByIndex', () => {
  it('jumps to a bot on Ctrl+1–9 on Windows/Linux', () => {
    for (const platform of ['win32', 'linux'] as const) {
      expect(resolveWindowShortcutAction(ctrlDigit(1), platform)).toEqual({
        type: 'jumpToBotIndex',
        index: 0
      })
      expect(resolveWindowShortcutAction(ctrlDigit(9), platform)).toEqual({
        type: 'jumpToBotIndex',
        index: 8
      })
    }
  })

  it('leaves macOS Ctrl+1–9 to tabs, where the bot range starts unbound', () => {
    // macOS keeps Cmd+1–9 for workspaces and Ctrl+1–9 for tabs; the bot range is unbound by default.
    expect(getEffectiveKeybindingsForAction('bot.selectByIndex', 'darwin')).toEqual([])
    expect(resolveWindowShortcutAction(ctrlDigit(1), 'darwin')).toEqual({
      type: 'jumpToTabIndex',
      index: 0
    })
  })

  it('gives Ctrl+1–9 up on Windows/Linux workspaces so bots own it', () => {
    for (const platform of ['win32', 'linux'] as const) {
      expect(getEffectiveKeybindingsForAction('workspace.selectByIndex', platform)).toEqual([])
    }
  })

  it('lets an explicit tab range override win over the bot default', () => {
    const keybindings: KeybindingOverrides = { 'tab.selectByIndex': ['Ctrl+1'] }
    expect(resolveWindowShortcutAction(ctrlDigit(1), 'win32', keybindings)).toEqual({
      type: 'jumpToTabIndex',
      index: 0
    })
  })

  it('reports the bot range by its action id', () => {
    expect(getWindowShortcutActionId({ type: 'jumpToBotIndex', index: 2 })).toBe(
      'bot.selectByIndex'
    )
  })

  it('follows a remap of the bot range', () => {
    const keybindings: KeybindingOverrides = { 'bot.selectByIndex': ['Alt+1'] }
    expect(
      resolveWindowShortcutAction(
        { type: 'keyDown', key: '1', code: 'Digit1', alt: true },
        'win32',
        keybindings
      )
    ).toEqual({ type: 'jumpToBotIndex', index: 0 })
    // The old chord no longer jumps to a bot.
    expect(resolveWindowShortcutAction(ctrlDigit(1), 'win32', keybindings)).toBeNull()
  })
})
