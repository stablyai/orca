import { describe, expect, it } from 'vitest'
import { getKeybindingDefinition } from './definitions'
import { getDefaultBindings } from './effective'
import { findKeybindingConflicts } from './formatting'
import { keybindingMatchesAction } from './matching'
import { nativeChatPromptClaimsShortcut } from './text-input-shortcut-policy'
import type { KeybindingPlatform } from './types'

const PLATFORMS: readonly KeybindingPlatform[] = ['darwin', 'linux', 'win32']

describe('chat.openModelPicker keybinding invariants', () => {
  it('registers chat.openModelPicker in the Chat group and scope, runsInChatPrompt, unbound by default', () => {
    const definition = getKeybindingDefinition('chat.openModelPicker')
    expect(definition).not.toBeNull()
    expect(definition).toMatchObject({
      id: 'chat.openModelPicker',
      title: 'Open model and effort picker',
      group: 'Chat',
      scope: 'chat',
      runsInChatPrompt: true
    })
    for (const platform of PLATFORMS) {
      expect(getDefaultBindings(definition!, platform)).toEqual([])
    }
  })

  it('has no default conflicts on macOS, Linux, or Windows including main-process interception', () => {
    for (const platform of PLATFORMS) {
      expect(
        findKeybindingConflicts(
          platform,
          {},
          {
            relevantActionIds: ['chat.openModelPicker'],
            includeMainProcessInterception: true
          }
        )
      ).toEqual([])
    }
  })

  it('honors user rebindings and explicit unbinding across platforms', () => {
    expect(
      keybindingMatchesAction(
        'chat.openModelPicker',
        { key: '/', code: 'Slash', metaKey: true },
        'darwin',
        { 'chat.openModelPicker': ['Mod+/'] }
      )
    ).toBe(true)
    expect(
      keybindingMatchesAction(
        'chat.openModelPicker',
        { key: '/', code: 'Slash', ctrlKey: true },
        'darwin',
        { 'chat.openModelPicker': ['Mod+/'] }
      )
    ).toBe(false)

    for (const platform of ['linux', 'win32'] satisfies KeybindingPlatform[]) {
      expect(
        keybindingMatchesAction(
          'chat.openModelPicker',
          { key: '/', code: 'Slash', ctrlKey: true },
          platform,
          { 'chat.openModelPicker': ['Mod+/'] }
        )
      ).toBe(true)
      expect(
        keybindingMatchesAction(
          'chat.openModelPicker',
          { key: 'm', code: 'KeyM', ctrlKey: true, altKey: true },
          platform,
          { 'chat.openModelPicker': ['Mod+Alt+M'] }
        )
      ).toBe(true)
    }

    expect(
      keybindingMatchesAction(
        'chat.openModelPicker',
        { key: 'm', code: 'KeyM', metaKey: true, altKey: true },
        'darwin',
        { 'chat.openModelPicker': ['Mod+Alt+M'] }
      )
    ).toBe(true)

    expect(
      keybindingMatchesAction(
        'chat.openModelPicker',
        { key: '/', code: 'Slash', metaKey: true },
        'darwin',
        { 'chat.openModelPicker': [] }
      )
    ).toBe(false)
    expect(
      keybindingMatchesAction(
        'chat.openModelPicker',
        { key: '/', code: 'Slash', metaKey: true },
        'darwin',
        {}
      )
    ).toBe(false)
  })

  it('allows bound chords in the chat prompt while still protecting IME, Option text entry, and prompt control keys', () => {
    expect(
      nativeChatPromptClaimsShortcut(
        { key: '/', code: 'Slash', metaKey: true },
        'darwin',
        'chat.openModelPicker',
        true
      )
    ).toBe(false)
    expect(
      nativeChatPromptClaimsShortcut(
        { key: 'm', code: 'KeyM', ctrlKey: true, altKey: true },
        'linux',
        'chat.openModelPicker',
        true
      )
    ).toBe(false)
    // runsInChatPrompt lets chords like Ctrl+P (normally Emacs-claimed on macOS) open the picker.
    expect(
      nativeChatPromptClaimsShortcut(
        { key: 'p', code: 'KeyP', ctrlKey: true },
        'darwin',
        'chat.openModelPicker',
        true
      )
    ).toBe(false)

    // IME composition stays owned by the prompt.
    expect(
      nativeChatPromptClaimsShortcut(
        { key: '/', code: 'Slash', metaKey: true, isComposing: true },
        'darwin',
        'chat.openModelPicker',
        true
      )
    ).toBe(true)
    expect(
      nativeChatPromptClaimsShortcut(
        { key: 'Process', code: 'Slash', metaKey: true },
        'darwin',
        'chat.openModelPicker',
        true
      )
    ).toBe(true)

    // macOS Option-character entry stays owned by the prompt.
    expect(
      nativeChatPromptClaimsShortcut(
        { key: 'µ', code: 'KeyM', altKey: true },
        'darwin',
        'chat.openModelPicker',
        true
      )
    ).toBe(true)

    // Prompt control keys remain owned by the prompt even with modifiers.
    for (const key of ['Enter', 'Escape', 'Tab']) {
      expect(
        nativeChatPromptClaimsShortcut(
          { key, metaKey: true },
          'darwin',
          'chat.openModelPicker',
          true
        )
      ).toBe(true)
    }
  })
})
