import { describe, expect, it } from 'vitest'
import { getKeybindingDefinition, isKeybindingActionId } from '../../keybindings/definitions'
import { pluginHostVersion } from '../installation/plugin-host-version'
import { satisfiesOrcaEngineRange } from '../manifest/plugin-manifest-engine-range'
import { parsePluginManifest } from '../manifest/plugin-manifest'
import { PLUGIN_HOST_API } from '../workers/plugin-host-api'
import {
  isPluginCommandAliasActionId,
  PLUGIN_COMMAND_ACTION_SINCE,
  PLUGIN_COMMAND_ALIAS_ACTION_IDS
} from './plugin-command-actions'

const BASE_MANIFEST = {
  manifestVersion: 2,
  id: 'quick-commands',
  publisher: 'acme',
  name: 'Quick Commands',
  version: '0.1.0',
  description: 'Keyboard shortcuts for built-in Orca actions',
  execution: 'declarative'
}

describe('chat.clear built-in plugin command action', () => {
  it('registers chat.clear as an unbound Chat keybinding and plugin alias action', () => {
    expect(isKeybindingActionId('chat.clear')).toBe(true)
    expect(PLUGIN_COMMAND_ALIAS_ACTION_IDS).toContain('chat.clear')
    expect(isPluginCommandAliasActionId('chat.clear')).toBe(true)
    expect(isPluginCommandAliasActionId('chat.unknown')).toBe(false)

    const definition = getKeybindingDefinition('chat.clear')
    expect(definition).not.toBeNull()
    expect(definition?.group).toBe('Chat')
    expect(definition?.scope).toBe('chat')
    expect(definition?.defaultBindings).toEqual({ darwin: [], linux: [], win32: [] })
  })

  it('accepts declarative commands and keybindings targeting chat.clear and enforces engines.orca', () => {
    const since = PLUGIN_COMMAND_ACTION_SINCE['chat.clear']
    expect(since).toMatch(/^\d+\.\d+\.\d+$/)
    expect(satisfiesOrcaEngineRange(pluginHostVersion('1.4.214'), `>=${since}`)).toBe(true)

    const valid = parsePluginManifest({
      ...BASE_MANIFEST,
      engines: { orca: `>=${since}` },
      contributes: {
        commands: [{ id: 'clear-chat', title: 'Clear Chat', action: 'chat.clear' }],
        keybindings: [{ command: 'clear-chat', key: 'Mod+Shift+K' }]
      }
    })
    expect(valid.ok).toBe(true)
    if (valid.ok) {
      expect(valid.manifest.contributes.commands).toEqual([
        { id: 'clear-chat', title: 'Clear Chat', action: 'chat.clear' }
      ])
      expect(valid.manifest.contributes.keybindings).toEqual([
        { command: 'clear-chat', key: 'Mod+Shift+K' }
      ])
    }

    const tooOld = parsePluginManifest({
      ...BASE_MANIFEST,
      engines: { orca: '>=1.4.291' },
      contributes: {
        commands: [{ id: 'clear-chat', title: 'Clear Chat', action: 'chat.clear' }],
        keybindings: [{ command: 'clear-chat', key: 'Mod+Shift+K' }]
      }
    })
    expect(tooOld.ok).toBe(false)
    if (!tooOld.ok) {
      expect(tooOld.error).toContain(`>=${since}`)
    }
  })

  it('enforces engines.orca for replaces: chat.clear and rejects unknown built-in actions', () => {
    const since = PLUGIN_COMMAND_ACTION_SINCE['chat.clear']
    const validReplace = parsePluginManifest({
      ...BASE_MANIFEST,
      execution: 'trusted-worker',
      pluginApi: 1,
      main: 'worker.mjs',
      engines: { orca: `>=${since}` },
      contributes: {
        commands: [{ id: 'custom-clear', title: 'Custom Clear', replaces: 'chat.clear' }]
      }
    })
    expect(validReplace.ok).toBe(true)

    const tooOldReplace = parsePluginManifest({
      ...BASE_MANIFEST,
      execution: 'trusted-worker',
      pluginApi: 1,
      main: 'worker.mjs',
      engines: { orca: '>=1.4.291' },
      contributes: {
        commands: [{ id: 'custom-clear', title: 'Custom Clear', replaces: 'chat.clear' }]
      }
    })
    expect(tooOldReplace.ok).toBe(false)
    if (!tooOldReplace.ok) {
      expect(tooOldReplace.error).toContain(`>=${since}`)
    }

    const unknownAction = parsePluginManifest({
      ...BASE_MANIFEST,
      engines: { orca: `>=${since}` },
      contributes: {
        commands: [{ id: 'bad-clear', title: 'Bad Clear', action: 'chat.notARealAction' }]
      }
    })
    expect(unknownAction.ok).toBe(false)
    if (!unknownAction.ok) {
      expect(unknownAction.error).toContain('unknown built-in action: chat.notARealAction')
    }
  })

  it('enforces engines.orca for chat.clear in format-1 manifests while preserving legacy format-1 commands', () => {
    const since = PLUGIN_COMMAND_ACTION_SINCE['chat.clear']
    const format1Base = {
      manifestVersion: 1,
      pluginApi: 1,
      id: 'quick-commands',
      publisher: 'acme',
      name: 'Quick Commands',
      version: '0.1.0'
    }

    const legacy = parsePluginManifest({
      ...format1Base,
      main: 'worker.mjs',
      engines: { orca: '>=1.4.291' },
      contributes: {
        commands: [
          { id: 'open-tasks', title: 'Open Tasks', action: 'view.tasks' },
          { id: 'custom-tasks', title: 'Custom Tasks', replaces: 'view.tasks' }
        ]
      }
    })
    expect(legacy.ok).toBe(true)

    const tooOldAction = parsePluginManifest({
      ...format1Base,
      engines: { orca: '>=1.4.291' },
      contributes: {
        commands: [
          { id: 'open-tasks', title: 'Open Tasks', action: 'view.tasks' },
          { id: 'clear-chat', title: 'Clear Chat', action: 'chat.clear' }
        ],
        keybindings: [{ command: 'clear-chat', key: 'Mod+Shift+K' }]
      }
    })
    expect(tooOldAction.ok).toBe(false)
    if (!tooOldAction.ok) {
      expect(tooOldAction.error).toContain(`>=${since}`)
      expect(tooOldAction.error).toContain('contributes.commands[1].action')
    }

    const validAction = parsePluginManifest({
      ...format1Base,
      engines: { orca: `>=${since}` },
      contributes: {
        commands: [{ id: 'clear-chat', title: 'Clear Chat', action: 'chat.clear' }],
        keybindings: [{ command: 'clear-chat', key: 'Mod+Shift+K' }]
      }
    })
    expect(validAction.ok).toBe(true)

    const tooOldReplace = parsePluginManifest({
      ...format1Base,
      main: 'worker.mjs',
      engines: { orca: '>=1.4.291' },
      contributes: {
        commands: [{ id: 'custom-clear', title: 'Custom Clear', replaces: 'chat.clear' }]
      }
    })
    expect(tooOldReplace.ok).toBe(false)
    if (!tooOldReplace.ok) {
      expect(tooOldReplace.error).toContain(`>=${since}`)
      expect(tooOldReplace.error).toContain('contributes.commands[0].replaces')
    }

    const validReplace = parsePluginManifest({
      ...format1Base,
      main: 'worker.mjs',
      engines: { orca: `>=${since}` },
      contributes: {
        commands: [{ id: 'custom-clear', title: 'Custom Clear', replaces: 'chat.clear' }]
      }
    })
    expect(validReplace.ok).toBe(true)
  })

  it('accepts chat.clear in commands.run host API params and rejects unknown actions', () => {
    expect(PLUGIN_HOST_API['commands.run'].params.safeParse({ action: 'chat.clear' }).success).toBe(
      true
    )
    expect(
      PLUGIN_HOST_API['commands.run'].params.safeParse({ action: 'chat.notARealAction' }).success
    ).toBe(false)
  })
})
