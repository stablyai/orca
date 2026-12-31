import { isTuiAgent } from '../agent-launch/catalog/tui-agent-config'
import { isAgentPermissionChoice } from '../agent-launch/permissions/tui-agent-permission-choice'
import {
  AI_ACTION_IDS,
  AI_TEXT_ACTION_IDS
} from '../source-control/ai/recipes/source-control-ai-actions'
import { isCustomAgentId } from '../source-control/ai/generation/commit-message-agent-spec'
import type { CommitMessageAiSettings } from '../source-control/ai/generation/commit-message-ai-types'
import type { SourceControlAiSettings } from '../source-control/ai/settings/source-control-ai-settings-types'
import type { VoiceSettings } from '../speech/speech-types'
import type {
  ClaudeManagedAccount,
  CodexManagedAccount
} from '../agent-accounts/managed-account-types'
import { isFiniteNumber } from '../validation/finite-number'

type ValueCheck = (value: unknown) => boolean

const RESERVED_PROTOTYPE_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype'
])

export const isReservedPrototypeKey = (key: string): boolean => RESERVED_PROTOTYPE_KEYS.has(key)

/** Rejects null, arrays, Date, Map, Set and class instances; accepts plain/null-proto objects. */
export function isActualPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false
  }
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

/** Filters an untrusted record down to safe own string entries (salvaging valid siblings). */
export function sanitizeStringRecord(value: unknown): Record<string, string> {
  if (!isActualPlainObject(value)) {
    return {}
  }
  const result: Record<string, string> = {}
  for (const [key, entry] of Object.entries(value)) {
    if (!RESERVED_PROTOTYPE_KEYS.has(key) && typeof entry === 'string') {
      result[key] = entry
    }
  }
  return result
}

const anyKey = (): boolean => true
const isBool: ValueCheck = (v) => typeof v === 'boolean'
const isStr: ValueCheck = (v) => typeof v === 'string'
const isNonEmptyStr: ValueCheck = (v) => typeof v === 'string' && v.length > 0
const isNullOrStr: ValueCheck = (v) => v === null || typeof v === 'string'
const isNonNegNum: ValueCheck = (v) => isFiniteNumber(v) && v >= 0
const isOneOf = (values: readonly string[]): ValueCheck => {
  const set = new Set<string>(values)
  return (v) => typeof v === 'string' && set.has(v)
}
const isOpt =
  (check: ValueCheck): ValueCheck =>
  (v) =>
    v === undefined || check(v)
const isNullOr =
  (check: ValueCheck): ValueCheck =>
  (v) =>
    v === null || check(v)
const isArrayOf =
  (check: ValueCheck): ValueCheck =>
  (v) =>
    Array.isArray(v) && v.every(check)
const isPlainRecordOf =
  (keyCheck: (k: string) => boolean, valCheck: ValueCheck): ValueCheck =>
  (v) =>
    isActualPlainObject(v) &&
    Object.entries(v).every(
      ([k, val]) => !RESERVED_PROTOTYPE_KEYS.has(k) && keyCheck(k) && valCheck(val)
    )
const isPlainStrMap = isPlainRecordOf(anyKey, isStr)
const isStrictObject =
  (spec: Readonly<Record<string, ValueCheck>>): ValueCheck =>
  (v) =>
    isActualPlainObject(v) &&
    Object.keys(v).every((k) => !RESERVED_PROTOTYPE_KEYS.has(k) && Object.hasOwn(spec, k)) &&
    Object.entries(spec).every(([k, check]) => check(Object.hasOwn(v, k) ? v[k] : undefined))

const ACCOUNT_BASE_SPEC = {
  id: isNonEmptyStr,
  email: isStr,
  wslDistro: isOpt(isNullOrStr),
  createdAt: isFiniteNumber,
  updatedAt: isFiniteNumber,
  lastAuthenticatedAt: isFiniteNumber,
  signedOutAt: isOpt(isFiniteNumber)
} as const

const checkCodexManagedAccount = isStrictObject({
  ...ACCOUNT_BASE_SPEC,
  managedHomePath: isStr,
  managedHomeRuntime: isOpt(isOneOf(['host', 'wsl'])),
  wslLinuxHomePath: isOpt(isNullOrStr),
  chatgptUser: isOpt(
    isStrictObject({
      id: isNonEmptyStr,
      email: isStr,
      providerAccountId: isOpt(isNullOrStr),
      workspaceAccountId: isOpt(isNullOrStr),
      lastAuthenticatedAt: isFiniteNumber
    })
  ),
  providerAccountId: isOpt(isNullOrStr),
  workspaceLabel: isOpt(isNullOrStr),
  workspaceAccountId: isOpt(isNullOrStr)
})

export function isCodexManagedAccount(value: unknown): value is CodexManagedAccount {
  return checkCodexManagedAccount(value)
}

const checkClaudeManagedAccount = isStrictObject({
  ...ACCOUNT_BASE_SPEC,
  managedAuthPath: isStr,
  managedAuthRuntime: isOpt(isOneOf(['host', 'wsl'])),
  wslLinuxAuthPath: isOpt(isNullOrStr),
  authMethod: isOneOf(['subscription-oauth', 'unknown']),
  organizationUuid: isOpt(isNullOrStr),
  organizationName: isOpt(isNullOrStr),
  claudeUser: isOpt(isStrictObject({ id: isNonEmptyStr, organizationUuid: isStr }))
})

export function isClaudeManagedAccount(value: unknown): value is ClaudeManagedAccount {
  return checkClaudeManagedAccount(value)
}

const VOICE_FIELD_CHECKS: { readonly [K in keyof VoiceSettings]-?: ValueCheck } = {
  enabled: isBool,
  sttModel: isStr,
  modelsDir: isStr,
  dictationLanguage: isStr,
  dictationMode: isOneOf(['toggle', 'hold']),
  dictationHoldToRecord: isBool,
  removeFillerWords: isBool,
  terminalConfirmBeforeInsert: isBool,
  openAiApiKeyConfigured: isBool,
  microphoneDeviceId: isNullOrStr,
  microphoneDeviceLabel: isNullOrStr,
  unloadModelAfterMinutes: isNullOr(isNonNegNum),
  stopAfterSilenceSeconds: isOpt(isNullOr(isNonNegNum)),
  speechGpu: isOpt(isOneOf(['auto', 'off'])),
  dictationTerms: isOpt(
    isArrayOf(
      isStrictObject({ term: isStr, heardAs: isOpt(isStr), hint: isOpt((v) => v === true) })
    )
  ),
  dictationRepoNameHint: isOpt(isBool),
  aiCleanup: isOpt(isBool),
  aiCleanupConsentAgent: isOpt(isStr),
  aiCleanupInstructions: isOpt(isStr),
  dictationCorrectionWord: isOpt(isStr)
}

const isVoiceFieldKey = (key: string): key is keyof VoiceSettings =>
  Object.hasOwn(VOICE_FIELD_CHECKS, key)

const isAiAgentId: ValueCheck = (v) =>
  v === null || isTuiAgent(v) || (typeof v === 'string' && isCustomAgentId(v))
const isAgentStringMap = isPlainRecordOf(isTuiAgent, isStr)
const isHostAgentStringMap = isPlainRecordOf(anyKey, isAgentStringMap)
const isModelCap = isStrictObject({
  id: isStr,
  label: isStr,
  thinkingLevels: isOpt(isArrayOf(isStrictObject({ id: isStr, label: isStr }))),
  defaultThinkingLevel: isOpt(isStr),
  isDefault: isOpt(isBool)
})
const isAgentModelsMap = isPlainRecordOf(isTuiAgent, isArrayOf(isModelCap))
const isActionChoiceValue = isStrictObject({ agentId: isTuiAgent, value: isNullOrStr })
const isSourceControlActionDefaults = isPlainRecordOf(
  isOneOf(AI_ACTION_IDS),
  isStrictObject({
    agentId: isOpt(isAiAgentId),
    commandInputTemplate: isOpt(isStr),
    agentArgs: isOpt(isStr),
    argumentChoices: isOpt(
      isStrictObject({
        syntaxAgent: isTuiAgent,
        nodes: isArrayOf(isStrictObject({ at: isNonNegNum, text: isStr }))
      })
    ),
    launchPreferences: isOpt(
      isStrictObject({
        agentId: isTuiAgent,
        modelSelection: isOpt(
          isStrictObject({
            base: isOneOf(['inherit', 'default']),
            model: isOpt(isActionChoiceValue),
            options: isOpt(isPlainRecordOf(anyKey, isActionChoiceValue))
          })
        ),
        model: isOpt(isStr),
        options: isOpt(isPlainStrMap),
        permissionMode: isOpt(isAgentPermissionChoice)
      })
    ),
    surface: isOpt(isOneOf(['chat', 'terminal'])),
    resolvedChoiceSources: isOpt(isActualPlainObject),
    launchPreferencesYieldToAgentArgs: isOpt((v) => v === true)
  })
)
const isAiTextActionId = isOneOf(AI_TEXT_ACTION_IDS)
const AI_COMMON_PARTIAL_FIELDS = {
  enabled: isOpt(isBool),
  agentId: isOpt(isAiAgentId),
  selectedModelByAgent: isOpt(isAgentStringMap),
  selectedModelByAgentByHost: isOpt(isHostAgentStringMap),
  discoveredModelsByAgent: isOpt(isAgentModelsMap),
  discoveredModelsByAgentByHost: isOpt(isPlainRecordOf(anyKey, isAgentModelsMap)),
  selectedThinkingByModel: isOpt(isPlainStrMap),
  customAgentCommand: isOpt(isStr)
} as const

const checkLoadedCommitMessageAi = isStrictObject({
  ...AI_COMMON_PARTIAL_FIELDS,
  customPrompt: isOpt(isStr)
})

const checkLoadedSourceControlAi = isStrictObject({
  ...AI_COMMON_PARTIAL_FIELDS,
  actions: isOpt(isSourceControlActionDefaults),
  discoveredAtByAgentByHost: isOpt(
    isPlainRecordOf(anyKey, isPlainRecordOf(isTuiAgent, isFiniteNumber))
  ),
  instructionsByOperation: isOpt(isPlainRecordOf(isAiTextActionId, isStr)),
  modelOverridesByOperation: isOpt(
    isPlainRecordOf(
      isAiTextActionId,
      isStrictObject({
        selectedModelByAgent: isOpt(isAgentStringMap),
        selectedModelByAgentByHost: isOpt(isHostAgentStringMap),
        selectedThinkingByModel: isOpt(isPlainStrMap)
      })
    )
  ),
  prCreationDefaults: isOpt(
    isStrictObject({
      draft: isOpt(isBool),
      useTemplate: isOpt(isBool),
      generateDetailsOnOpen: isOpt(isBool),
      openAfterCreate: isOpt(isBool)
    })
  ),
  launchActionDefaults: isOpt(isSourceControlActionDefaults)
})

export function isLoadedCommitMessageAiSettings(value: unknown): value is CommitMessageAiSettings {
  return checkLoadedCommitMessageAi(value)
}

export function isLoadedSourceControlAiSettings(value: unknown): value is SourceControlAiSettings {
  return checkLoadedSourceControlAi(value)
}

/** Salvages valid VoiceSettings siblings on load, replacing only damaged fields with defaults. */
export function salvageLoadedVoiceSettings(
  raw: unknown,
  defaults: VoiceSettings,
  migratedDictation: Pick<VoiceSettings, 'dictationMode' | 'dictationHoldToRecord'>
): { voice: VoiceSettings; repaired: boolean } {
  if (raw === undefined) {
    return { voice: { ...defaults, ...migratedDictation }, repaired: false }
  }
  if (!isActualPlainObject(raw)) {
    return { voice: { ...defaults, ...migratedDictation }, repaired: true }
  }
  let repaired = false
  const next: Record<string, unknown> = { ...defaults }
  for (const [key, value] of Object.entries(raw)) {
    if (RESERVED_PROTOTYPE_KEYS.has(key)) {
      repaired = true
    } else if (key === 'dictationMode' || key === 'dictationHoldToRecord') {
      continue
    } else if (isVoiceFieldKey(key)) {
      if (value === undefined) {
        if (Object.hasOwn(defaults, key)) {
          repaired = true
        }
      } else if (VOICE_FIELD_CHECKS[key](value)) {
        next[key] = value
      } else {
        repaired = true
      }
    } else {
      // Keep unrecognized future keys inside voice for downgrade/re-upgrade safety.
      next[key] = value
    }
  }
  next.dictationMode = migratedDictation.dictationMode
  next.dictationHoldToRecord = migratedDictation.dictationHoldToRecord
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every known VoiceSettings key was checked or filled from defaults.
  return { voice: next as VoiceSettings, repaired }
}

/** Salvages valid account entries from a persisted list without cloning healthy lists. */
export function salvageLoadedAccountList<T>(
  raw: unknown,
  isItem: (value: unknown) => value is T
): { accounts: T[]; repaired: boolean } {
  if (raw === undefined) {
    return { accounts: [], repaired: false }
  }
  if (!Array.isArray(raw)) {
    return { accounts: [], repaired: true }
  }
  const valid: T[] = []
  let repaired = false
  for (const entry of raw) {
    if (isItem(entry)) {
      valid.push(entry)
    } else {
      repaired = true
    }
  }
  return { accounts: valid, repaired }
}
