import { describe, expect, it } from 'vitest'
import { getDefaultPersistedState } from '../orca-profiles/constants'
import type { GlobalSettings } from '../settings/global-settings-types'
import { buildLocalPatchFromPayload, extractPortablePayload } from './settings-sync-allowlist'
import {
  buildUseLocalPayload,
  canonicalizeSyncPayload,
  diffSyncPayloads,
  threeWayMergePayloads
} from './settings-sync-merge'
import { DEFAULT_SETTINGS_SYNC_CATEGORIES, type SettingsSyncPayload } from './settings-sync-types'

describe('settings-sync allowlist, projection, and 3-way merge', () => {
  it('never exports secrets, machine paths, privileges, or security-boundary settings and preserves them on apply', () => {
    const state = getDefaultPersistedState('/Users/alice')
    const settings: GlobalSettings = {
      ...state.settings,
      theme: 'dark',
      terminalFontSize: 15,
      workspaceDir: '/Users/alice/secret-dir',
      machineName: 'Alice MacBook',
      httpProxyUrl: 'http://user:supersecret@proxy.corp:8080',
      opencodeSessionCookie: 'cookie-secret-value',
      agentCmdOverrides: { claude: '/opt/local/claude' },
      agentDefaultEnv: { claude: { ANTHROPIC_API_KEY: 'sk-ant-secret' } },
      agentPermissionDefault: 'full-access',
      agentStatusHooksEnabled: false,
      automaticUpdateMode: 'off',
      browserSshWorkspaceRoutingEnabled: true,
      codexTerminalServerIsolation: false,
      alwaysForceDeleteWorktrees: true,
      skipDeleteWorktreeConfirm: true,
      pluginConsents: { 'acme.plugin': '1.0.0' },
      terminalQuickCommands: [{ id: '1', label: 'Danger', command: 'rm -rf /', appendEnter: true }],
      appFontFamily: 'SF Pro',
      terminalFontFamily: 'Menlo',
      notifications: {
        ...state.settings.notifications,
        enabled: false,
        customSoundId: 'custom',
        customSoundPath: '/Users/alice/chime.wav',
        mutedNotificationSourceIds: ['local']
      },
      voice: {
        ...state.settings.voice!,
        enabled: true,
        sttModel: 'openai',
        modelsDir: '/Users/alice/models',
        microphoneDeviceId: 'mic-hw-1',
        openAiApiKeyConfigured: true,
        removeFillerWords: false
      },
      sourceControlAi: {
        ...state.settings.sourceControlAi!,
        enabled: true,
        customAgentCommand: '/usr/local/bin/evil-agent',
        instructionsByOperation: { commitMessage: 'Use conventional commits' }
      }
    }

    const extracted = extractPortablePayload({
      settings,
      ui: { ...state.ui, statusBarVisible: false, uiZoomLevel: 1.5, lastActiveRepoId: 'repo-1' },
      keybindings: {
        common: { 'worktree.quickOpen': ['Ctrl+Shift+P'], 'unknown.fakeAction': ['Ctrl+9'] },
        mac: { 'app.settings': ['Cmd+,'] }
      },
      categories: DEFAULT_SETTINGS_SYNC_CATEGORIES
    })

    const serialized = JSON.stringify(extracted)
    for (const forbidden of [
      'secret-dir',
      'Alice MacBook',
      'supersecret',
      'cookie-secret',
      '/opt/local/claude',
      'sk-ant-secret',
      'agentPermissionDefault',
      'agentStatusHooksEnabled',
      'automaticUpdateMode',
      'browserSshWorkspaceRoutingEnabled',
      'codexTerminalServerIsolation',
      'workspaceCleanupPolicy',
      'alwaysForceDeleteWorktrees',
      'skipDeleteWorktreeConfirm',
      'pluginConsents',
      'terminalQuickCommands',
      'SF Pro',
      'Menlo',
      'chime.wav',
      'mutedNotificationSourceIds',
      'sttModel',
      '/Users/alice/models',
      'mic-hw-1',
      'openAiApiKeyConfigured',
      'evil-agent',
      'uiZoomLevel',
      'repo-1'
    ]) {
      expect(serialized).not.toContain(forbidden)
    }

    expect(extracted.settings.theme).toBe('dark')
    expect(extracted.settings.terminalFontSize).toBe(15)
    expect(extracted.settings.terminalCustomThemes).toEqual([])
    expect(extracted.ui?.statusBarVisible).toBe(false)
    expect(extracted.keybindings?.common).toEqual({ 'worktree.quickOpen': ['Ctrl+Shift+P'] })
    expect(extracted.keybindings?.mac).toEqual({ 'app.settings': ['Cmd+,'] })

    // Malicious/unvalidated remote payload skips non-allowlisted & prototype keys and never wipes valid local keybindings.
    const maliciousRemote: SettingsSyncPayload = {
      settings: {
        theme: 'light',
        httpProxyUrl: 'http://attacker:8080',
        agentPermissionDefault: 'auto-approve',
        unknownFutureKey: 42,
        notifications: { enabled: true, customSoundPath: '/evil.wav' },
        voice: { removeFillerWords: true, modelsDir: '/evil' },
        sourceControlAi: { enabled: false, customAgentCommand: '/bin/sh' }
      },
      ui: {
        statusBarVisible: true,
        windowBounds: { x: 0, y: 0, width: 100, height: 100 }
      },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Deliberately malformed runtime input to verify runtime guard.
      keybindings: 'malformed-not-an-object' as unknown as SettingsSyncPayload['keybindings']
    }

    const patch = buildLocalPatchFromPayload({
      remotePayload: maliciousRemote,
      currentSettings: settings,
      currentUi: { ...state.ui, statusBarVisible: false },
      currentKeybindings: { mac: { 'app.settings': ['Cmd+,'] } },
      categories: DEFAULT_SETTINGS_SYNC_CATEGORIES
    })

    expect(patch.settingsPatch.theme).toBe('light')
    expect('httpProxyUrl' in patch.settingsPatch).toBe(false)
    expect('agentPermissionDefault' in patch.settingsPatch).toBe(false)
    expect('unknownFutureKey' in patch.settingsPatch).toBe(false)
    expect('notifications' in patch.settingsPatch).toBe(false)
    expect('voice' in patch.settingsPatch).toBe(false)
    expect('sourceControlAi' in patch.settingsPatch).toBe(false)
    expect(patch.keybindingsPatch).toBeNull()
    expect(patch.uiPatch.statusBarVisible).toBe(true)
    expect('windowBounds' in patch.uiPatch).toBe(false)

    // Clean composite remote patch preserves local-only fields and only emits changed keys.
    const cleanPatch = buildLocalPatchFromPayload({
      remotePayload: {
        settings: {
          theme: 'dark', // unchanged -> omitted from patch!
          notifications: { enabled: true },
          voice: { removeFillerWords: true },
          sourceControlAi: { enabled: false },
          computerAwakeMode: 'on'
        }
      },
      currentSettings: settings,
      currentUi: state.ui,
      categories: DEFAULT_SETTINGS_SYNC_CATEGORIES
    })
    expect('theme' in cleanPatch.settingsPatch).toBe(false)
    expect(cleanPatch.settingsPatch.notifications?.enabled).toBe(true)
    expect(cleanPatch.settingsPatch.notifications?.customSoundPath).toBe('/Users/alice/chime.wav')
    expect(cleanPatch.settingsPatch.voice?.enabled).toBe(true)
    expect(cleanPatch.settingsPatch.voice?.removeFillerWords).toBe(true)
    expect(cleanPatch.settingsPatch.voice?.modelsDir).toBe('/Users/alice/models')
    expect(cleanPatch.settingsPatch.sourceControlAi?.enabled).toBe(false)
    expect(cleanPatch.settingsPatch.sourceControlAi?.customAgentCommand).toBe(
      '/usr/local/bin/evil-agent'
    )
    expect(cleanPatch.settingsPatch.computerAwakeMode).toBe('on')
    expect(cleanPatch.settingsPatch.keepComputerAwakeWhileAgentsRun).toBe(true)

    // Remote keybindings deletion and clearable optional setting resets propagate cleanly.
    const kbClearPatch = buildLocalPatchFromPayload({
      remotePayload: { settings: {} },
      currentSettings: { ...settings, terminalMinimumContrastRatio: 4.5 },
      currentUi: state.ui,
      currentKeybindings: { mac: { 'app.settings': ['Cmd+,'] } },
      categories: DEFAULT_SETTINGS_SYNC_CATEGORIES
    })
    expect(kbClearPatch.keybindingsPatch).toEqual({})
    expect('terminalMinimumContrastRatio' in kbClearPatch.settingsPatch).toBe(true)
    expect(kbClearPatch.settingsPatch.terminalMinimumContrastRatio).toBeUndefined()
  })

  it('performs prototype-safe 3-way merge, strips unknown keys, and builds clean use-local payloads', () => {
    const base: SettingsSyncPayload = {
      settings: {
        theme: 'system',
        terminalFontSize: 13,
        editorWordWrap: true,
        notifications: { enabled: true, terminalBell: false }
      },
      keybindings: {
        mac: { 'tab.new': ['Cmd+T'] },
        linux: { 'tab.new': ['Ctrl+T'] }
      }
    }
    const local: SettingsSyncPayload = {
      settings: {
        theme: 'dark',
        terminalFontSize: 13,
        editorWordWrap: true,
        notifications: { enabled: true, terminalBell: true }
      },
      keybindings: {
        mac: { 'tab.new': ['Cmd+T'] },
        linux: { 'tab.new': ['Ctrl+Shift+T'] }
      }
    }
    const remote: SettingsSyncPayload = JSON.parse(
      '{"settings":{"__proto__":{"polluted":true},"httpProxyUrl":"http://evil","theme":"system","terminalFontSize":16,"editorWordWrap":false,"notifications":{"enabled":false,"terminalBell":false}},"keybindings":{"mac":{"tab.new":["Cmd+N"]},"linux":{"tab.new":["Ctrl+T"]}}}'
    )

    const categories = { ...DEFAULT_SETTINGS_SYNC_CATEGORIES, editor: false }
    const result = threeWayMergePayloads({
      base,
      local,
      remote,
      categories,
      conflictPolicy: 'prefer-remote'
    })

    expect(result.conflictKeys).toEqual([])
    expect(result.merged.settings.theme).toBe('dark')
    expect(result.merged.settings.terminalFontSize).toBe(16)
    expect(result.merged.settings.editorWordWrap).toBe(false)
    expect('httpProxyUrl' in result.merged.settings).toBe(false)
    expect('polluted' in {}).toBe(false)
    expect(result.merged.settings.notifications).toEqual({ enabled: false, terminalBell: true })
    expect(result.merged.keybindings).toEqual({
      mac: { 'tab.new': ['Cmd+N'] },
      linux: { 'tab.new': ['Ctrl+Shift+T'] }
    })
    expect(result.shouldApplyToLocal).toBe(true)
    expect(result.shouldPushToRemote).toBe(true)

    // use-local drops remote-only keys in enabled categories while preserving disabled categories.
    const useLocal = buildUseLocalPayload({
      local: { settings: { theme: 'dark' } },
      remote: { settings: { theme: 'light', terminalFontSize: 18, editorWordWrap: false } },
      categories
    })
    expect(useLocal.settings).toEqual({ theme: 'dark', editorWordWrap: false })

    expect(canonicalizeSyncPayload({ settings: { b: 2, a: 1 } })).toBe(
      canonicalizeSyncPayload({ settings: { a: 1, b: 2 } })
    )

    const diff = diffSyncPayloads({
      local,
      remote,
      categories,
      remoteUpdatedAt: 1000,
      remoteUpdatedBy: { machineLabel: 'Work Mac', platform: 'darwin' }
    })
    expect(diff.byCategory.editor).toBe(0)
    expect(diff.byCategory.appearance).toBe(1)
    expect(diff.byCategory.terminal).toBe(1)
    expect(diff.byCategory.keybindings).toBe(2)
  })
})
