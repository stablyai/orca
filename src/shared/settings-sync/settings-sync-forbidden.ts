import {
  SETTINGS_SYNC_KEYBINDING_BUCKETS,
  type SettingsSyncKeybindingsPayload
} from './settings-sync-types'
import { PROTOTYPE_KEYS } from './settings-sync-schemas'

const FORBIDDEN_SYNC_KEY_PATTERN =
  /(?:secret|password|passwd|passphrase|cookie|privatekey|apikey|accesstoken|refreshtoken|authtoken|oauthtoken|sessiontoken|sessionlink|idtoken|githubtoken|gitlabtoken|bearer|credential|authorization|authheader|sshkey|signingkey|encryptionkey)/i

const FORBIDDEN_NORMALIZED_SYNC_KEYS = new Set(
  [
    'workspaceDir',
    'workspaceDirHistory',
    'floatingTerminalCwd',
    'floatingTerminalTrustedCwds',
    'terminalDefaultShell',
    'terminalDefaultShellArgs',
    'terminalWindowsShell',
    'terminalWindowsPowerShellImplementation',
    'terminalWindowsWslDistro',
    'terminalQuickCommands',
    'terminalAllowOsc52Clipboard',
    'agentCmdOverrides',
    'agentDefaultEnv',
    'agentDefaultArgs',
    'agentStateRulesPath',
    'agentPermissionDefault',
    'agentPermissionOverrides',
    'agentWorkspaceTrustEnabled',
    'alwaysForceDeleteWorktrees',
    'alwaysForceDeletePreservedBranches',
    'httpProxyUrl',
    'httpProxyBypassRules',
    'nodeDistMirrorUrl',
    'giteaApiBaseUrl',
    'customSoundPath',
    'modelsDir',
    'microphoneDeviceId',
    'microphoneDeviceLabel',
    'speechGpu',
    'customAgentCommand',
    'trustedOrcaHooks',
    'agentStatusHooksEnabled',
    'codexTerminalServerIsolation',
    'browserKagiSessionLink',
    'browserExtensionsEnabled',
    'browserProfileScope',
    'computerAwakeMode',
    'keepComputerAwakeWhileAgentsRun',
    'aiCleanup',
    'aiCleanupConsentAgent',
    'pluginConsents',
    'pluginExternalHostGrants',
    'devPluginPaths',
    'machineName',
    'telemetry',
    'windowBounds',
    'codexManagedAccounts',
    'claudeManagedAccounts',
    'codexSessionSourceHome',
    'androidSdkPath',
    'mobilePairingCustomAddress',
    'mobilePairingCustomAddresses',
    'openInApplications',
    'nativeChatPermissionMode',
    'nativeChatShellEnvironmentVariables',
    'orchestrationCoordinatorApprovalsEnabled',
    'aiVaultSearch',
    'skipCloseTerminalWithRunningProcessConfirm',
    'skipDeleteAutomationConfirm',
    'skipDeleteArtifactConfirm',
    'skipCodexRateLimitResetConfirm',
    'skipClaudeRateLimitResetConfirm'
  ].map((k) => k.toLowerCase().replace(/[\s_.-]+/g, ''))
)

export function isForbiddenSyncKey(key: string): boolean {
  if (PROTOTYPE_KEYS.has(key)) {
    return true
  }
  if (key === 'browserPasswordsOfferToSave') {
    return false
  }
  const normalized = key.toLowerCase().replace(/[\s_.-]+/g, '')
  return (
    FORBIDDEN_NORMALIZED_SYNC_KEYS.has(normalized) || FORBIDDEN_SYNC_KEY_PATTERN.test(normalized)
  )
}

export function isKeybindingActionIgnored(
  ignoredKeys: ReadonlySet<string> | undefined,
  bucket: 'common' | 'mac' | 'windows' | 'linux',
  actionId: string
): boolean {
  if (!ignoredKeys || ignoredKeys.size === 0) {
    return false
  }
  return (
    ignoredKeys.has('keybindings') ||
    ignoredKeys.has(`keybindings.${bucket}`) ||
    ignoredKeys.has(`keybindings.${bucket}:${actionId}`)
  )
}

export function stripIgnoredKeybindings(
  keybindings: SettingsSyncKeybindingsPayload | undefined,
  ignoredKeys: ReadonlySet<string> | undefined
): SettingsSyncKeybindingsPayload | undefined {
  if (!keybindings || !ignoredKeys || ignoredKeys.size === 0) {
    return keybindings
  }
  if (ignoredKeys.has('keybindings')) {
    return undefined
  }
  const kbOut: SettingsSyncKeybindingsPayload = {}
  for (const bucket of SETTINGS_SYNC_KEYBINDING_BUCKETS) {
    const entries = keybindings[bucket]
    if (!entries || ignoredKeys.has(`keybindings.${bucket}`)) {
      continue
    }
    const kept = Object.fromEntries(
      Object.entries(entries).filter(([id]) => !isKeybindingActionIgnored(ignoredKeys, bucket, id))
    )
    if (Object.keys(kept).length > 0) {
      kbOut[bucket] = kept
    }
  }
  return Object.keys(kbOut).length > 0 ? kbOut : undefined
}
