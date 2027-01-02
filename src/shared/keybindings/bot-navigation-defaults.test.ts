import { describe, expect, it } from 'vitest'
import { getDefaultBindings } from './effective'
import { getKeybindingDefinition, getLegacySearchBindings } from './definitions'
import { findKeybindingActionsForBinding } from './formatting'
import { resolveKeybindingOverrides } from './profile-defaults'

const PLATFORMS = ['darwin', 'linux', 'win32'] as const

describe('bot navigation defaults', () => {
  it('binds Previous bot to a chord no other global action owns', () => {
    for (const platform of PLATFORMS) {
      const definition = getKeybindingDefinition('bot.navigateUp')!
      const bindings = getDefaultBindings(definition, platform)
      expect(bindings).toEqual(['Mod+Shift+K'])
      for (const binding of bindings) {
        expect(findKeybindingActionsForBinding(binding, platform, undefined, ['global'])).toEqual([
          'bot.navigateUp'
        ])
      }
    }
  })

  it('keeps Mod+K on Search everything instead of Previous bot', () => {
    for (const platform of PLATFORMS) {
      expect(findKeybindingActionsForBinding('Mod+K', platform, undefined, ['global'])).toContain(
        'worktree.palette'
      )
      expect(
        findKeybindingActionsForBinding('Mod+K', platform, undefined, ['global'])
      ).not.toContain('bot.navigateUp')
    }
  })

  it('keeps the legacy macOS Search everything chord for old profiles', () => {
    const legacy = getLegacySearchBindings('darwin')
    expect(legacy['worktree.palette']).toEqual(['Mod+J'])
    const resolved = resolveKeybindingOverrides('darwin', {}, legacy)
    expect(resolved['worktree.palette']).toEqual(['Mod+J'])
    expect(getDefaultBindings(getKeybindingDefinition('bot.navigateDown')!, 'darwin')).toEqual([
      'Mod+J'
    ])
  })
})
