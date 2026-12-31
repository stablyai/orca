import { isTuiAgent } from '../agent-launch/catalog/tui-agent-config'
import { normalizeAgentModelOptionChoices } from '../agent-launch/choices/agent-launch-choices'
import { isAgentPermissionChoice } from '../agent-launch/permissions/tui-agent-permission-choice'
import {
  AI_ACTION_IDS,
  AI_TEXT_ACTION_IDS,
  SOURCE_CONTROL_LAUNCH_ACTION_IDS
} from '../source-control/ai/recipes/source-control-ai-actions'
import { normalizeActionArgumentDocument } from '../source-control/ai/recipes/source-control-action-argument-document'
import { normalizeActionModelSelection } from '../source-control/ai/recipes/source-control-action-model-selection'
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
type SalvageResult<T> = { value: T; repaired: boolean }
type Salvager<T> = (value: unknown) => SalvageResult<T> | null

const RESERVED_PROTOTYPE_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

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
export const sanitizeStringRecord = (value: unknown): Record<string, string> =>
  salvageObjectEntries<Record<string, string>>(value, (_k, v) =>
    typeof v === 'string' ? undefined : null
  )?.value ?? {}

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
function isOpt(check: ValueCheck): ValueCheck {
  return (v) => v === undefined || check(v)
}
function isNullOr(check: ValueCheck): ValueCheck {
  return (v) => v === null || check(v)
}
function isStrictObject(spec: Readonly<Record<string, ValueCheck>>): ValueCheck {
  return (v) =>
    isActualPlainObject(v) &&
    Object.keys(v).every((k) => !RESERVED_PROTOTYPE_KEYS.has(k) && Object.hasOwn(spec, k)) &&
    Object.entries(spec).every(([k, check]) => check(Object.hasOwn(v, k) ? v[k] : undefined))
}
function checkField(check: ValueCheck): Salvager<unknown> {
  return (value) => (check(value) ? { value, repaired: false } : null)
}

const salvageArrayOf =
  <T>(salvageItem: Salvager<T>): Salvager<T[]> =>
  (raw) => {
    if (!Array.isArray(raw)) {
      return null
    }
    let valid: T[] | null = null
    let repaired = false
    for (let i = 0; i < raw.length; i += 1) {
      const salvaged = salvageItem(raw[i])
      if (salvaged === null || salvaged.repaired || salvaged.value !== raw[i]) {
        repaired = true
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: items 0..i-1 passed salvageItem.
        valid ??= raw.slice(0, i) as T[]
      }
      if (salvaged !== null) {
        valid?.push(salvaged.value)
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every element passed salvageItem when valid is null.
    return { value: valid ?? (raw as T[]), repaired }
  }

/** Lazily copies a plain object only when reserved keys are stripped or an entry is salvaged/dropped. */
function salvageObjectEntries<T>(
  value: unknown,
  handleEntry: (key: string, entry: unknown) => SalvageResult<unknown> | null | undefined
): SalvageResult<T> | null {
  if (!isActualPlainObject(value)) {
    return null
  }
  let repaired = false
  let copy: Record<string, unknown> | null = null
  const entries = Object.entries(value)
  for (let i = 0; i < entries.length; i += 1) {
    const [key, entry] = entries[i]
    const res = RESERVED_PROTOTYPE_KEYS.has(key) ? null : handleEntry(key, entry)
    if (res === null || (res !== undefined && (res.repaired || res.value !== entry))) {
      repaired = true
      copy ??= Object.fromEntries(entries.slice(0, i))
    }
    if (copy !== null && res !== null) {
      copy[key] = res === undefined ? entry : res.value
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: entries were validated or omitted and reserved keys stripped.
  return { value: (copy ?? value) as T, repaired }
}

const stripReservedKeys = (source: Record<string, unknown>) =>
  salvageObjectEntries<Record<string, unknown>>(source, () => undefined)!

/** Validates required/known record members while keeping ordinary future keys and stripping reserved names. */
function salvagePersistedRecord<T>(
  spec: Readonly<Record<string, ValueCheck>>,
  nested?: Readonly<Record<string, Salvager<unknown>>>
): Salvager<T> {
  return (value) => {
    if (
      !isActualPlainObject(value) ||
      !Object.entries(spec).every(([k, check]) =>
        check(Object.hasOwn(value, k) ? value[k] : undefined)
      )
    ) {
      return null
    }
    let invalidNested = false
    const res = salvageObjectEntries<T>(value, (key, entry) => {
      if (!nested || !Object.hasOwn(nested, key) || entry === undefined) {
        return undefined
      }
      const child = nested[key](entry)
      invalidNested ||= child === null
      return child
    })
    return invalidNested ? null : res
  }
}

function verifyWith<T>(
  res: SalvageResult<T> | null,
  verify: (value: T) => void
): SalvageResult<T> | null {
  if (!res) {
    return null
  }
  try {
    verify(res.value)
    return res
  } catch {
    return null
  }
}

function salvagePersistedFields<T>(
  rules: Readonly<Record<string, Salvager<unknown>>>
): Salvager<T> {
  return (value) =>
    salvageObjectEntries<T>(value, (key, entry) =>
      Object.hasOwn(rules, key) ? (entry === undefined ? null : rules[key](entry)) : undefined
    )
}
function salvagePersistedMap<T>(
  isKnownKey: (key: string) => boolean,
  salvageEntry: (value: unknown, key: string) => SalvageResult<unknown> | null
): Salvager<T> {
  return (value) =>
    salvageObjectEntries<T>(value, (key, entry) =>
      isKnownKey(key)
        ? salvageEntry(entry, key)
        : isActualPlainObject(entry)
          ? stripReservedKeys(entry)
          : undefined
    )
}

const ACCOUNT_BASE_SPEC = {
  id: isNonEmptyStr,
  email: isStr,
  wslDistro: isOpt(isNullOrStr),
  createdAt: isFiniteNumber,
  updatedAt: isFiniteNumber,
  lastAuthenticatedAt: isFiniteNumber,
  signedOutAt: isOpt(isFiniteNumber)
} as const
const CHATGPT_USER_SPEC = {
  id: isNonEmptyStr,
  email: isStr,
  providerAccountId: isOpt(isNullOrStr),
  workspaceAccountId: isOpt(isNullOrStr),
  lastAuthenticatedAt: isFiniteNumber
} as const
const CODEX_ACCOUNT_SCALAR_SPEC = {
  ...ACCOUNT_BASE_SPEC,
  managedHomePath: isStr,
  managedHomeRuntime: isOpt(isOneOf(['host', 'wsl'])),
  wslLinuxHomePath: isOpt(isNullOrStr),
  providerAccountId: isOpt(isNullOrStr),
  workspaceLabel: isOpt(isNullOrStr),
  workspaceAccountId: isOpt(isNullOrStr)
} as const
const CLAUDE_USER_SPEC = { id: isNonEmptyStr, organizationUuid: isStr } as const
const CLAUDE_ACCOUNT_SCALAR_SPEC = {
  ...ACCOUNT_BASE_SPEC,
  managedAuthPath: isStr,
  managedAuthRuntime: isOpt(isOneOf(['host', 'wsl'])),
  wslLinuxAuthPath: isOpt(isNullOrStr),
  authMethod: isOneOf(['subscription-oauth', 'unknown']),
  organizationUuid: isOpt(isNullOrStr),
  organizationName: isOpt(isNullOrStr)
} as const

const checkCodexManagedAccount = isStrictObject({
  ...CODEX_ACCOUNT_SCALAR_SPEC,
  chatgptUser: isOpt(isStrictObject(CHATGPT_USER_SPEC))
})
const checkClaudeManagedAccount = isStrictObject({
  ...CLAUDE_ACCOUNT_SCALAR_SPEC,
  claudeUser: isOpt(isStrictObject(CLAUDE_USER_SPEC))
})
export const isCodexManagedAccount = (value: unknown): value is CodexManagedAccount =>
  checkCodexManagedAccount(value)
export const isClaudeManagedAccount = (value: unknown): value is ClaudeManagedAccount =>
  checkClaudeManagedAccount(value)
export const salvageLoadedCodexManagedAccount = salvagePersistedRecord<CodexManagedAccount>(
  CODEX_ACCOUNT_SCALAR_SPEC,
  { chatgptUser: salvagePersistedRecord(CHATGPT_USER_SPEC) }
)
export const salvageLoadedClaudeManagedAccount = salvagePersistedRecord<ClaudeManagedAccount>(
  CLAUDE_ACCOUNT_SCALAR_SPEC,
  { claudeUser: salvagePersistedRecord(CLAUDE_USER_SPEC) }
)
const DICTATION_TERM_SPEC = {
  term: isStr,
  heardAs: isOpt(isStr),
  hint: isOpt((v) => v === true)
} as const
const salvageDictationTerms = salvageArrayOf(salvagePersistedRecord(DICTATION_TERM_SPEC))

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
  dictationTerms: isOpt((v) => Array.isArray(v) && v.every(isStrictObject(DICTATION_TERM_SPEC))),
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
const isAiActionId = isOneOf(AI_ACTION_IDS)
const isAiTextActionId = isOneOf(AI_TEXT_ACTION_IDS)
const isLaunchActionId = isOneOf(SOURCE_CONTROL_LAUNCH_ACTION_IDS)
const isModelSelectionBase = isOneOf(['inherit', 'default'])
const isActionSurface = isOneOf(['chat', 'terminal'])
const salvagePlainStrMap = salvagePersistedMap(anyKey, checkField(isStr))
const salvageAgentStringMap = salvagePersistedMap(isTuiAgent, checkField(isStr))
const salvageHostAgentStringMap = salvagePersistedMap(anyKey, salvageAgentStringMap)
const salvageModelCap = salvagePersistedRecord(
  { id: isStr, label: isStr, defaultThinkingLevel: isOpt(isStr), isDefault: isOpt(isBool) },
  { thinkingLevels: salvageArrayOf(salvagePersistedRecord({ id: isStr, label: isStr })) }
)
const salvageAgentModelsMap = salvagePersistedMap(isTuiAgent, salvageArrayOf(salvageModelCap))
const isActionChoiceVal: ValueCheck = (v) =>
  v === null || (typeof v === 'string' && Boolean(normalizeAgentModelOptionChoices({ model: v })))
const salvageActionChoiceValue = salvagePersistedRecord({
  agentId: isTuiAgent,
  value: isActionChoiceVal
})
const salvageModelSelectionFields = salvagePersistedFields({
  base: checkField(isModelSelectionBase),
  model: salvageActionChoiceValue,
  options: (v) => {
    const res = salvageObjectEntries<Record<string, unknown>>(v, (k, e) =>
      normalizeAgentModelOptionChoices({ options: { [k]: 'value' } })
        ? salvageActionChoiceValue(e)
        : null
    )
    return res && Object.keys(res.value).length <= 32 ? res : null
  }
})
const salvageActionModelSelection: Salvager<unknown> = (v) =>
  isActualPlainObject(v) && isModelSelectionBase(v.base)
    ? verifyWith(salvageModelSelectionFields(v), normalizeActionModelSelection)
    : null
const LAUNCH_PREF_BASE_RULES = {
  agentId: checkField(isTuiAgent),
  model: checkField(isStr),
  options: salvagePlainStrMap,
  effort: checkField(isStr),
  permissionMode: checkField(isAgentPermissionChoice)
} as const
const salvageLaunchPrefsForLaunch = salvagePersistedFields({
  ...LAUNCH_PREF_BASE_RULES,
  modelSelection: salvageActionModelSelection
})
const salvageLaunchPrefsForText = salvagePersistedFields({
  ...LAUNCH_PREF_BASE_RULES,
  modelSelection: () => null
})
const salvageArgumentChoicesShape = salvagePersistedRecord(
  { syntaxAgent: isTuiAgent },
  { nodes: salvageArrayOf(salvagePersistedRecord({ at: isNonNegNum, text: isStr })) }
)
const salvageArgumentChoices = (value: unknown, agentId: unknown, agentArgs: unknown) =>
  typeof agentArgs === 'string'
    ? verifyWith(salvageArgumentChoicesShape(value), (shaped) =>
        normalizeActionArgumentDocument({ agentArgs }, shaped, agentId)
      )
    : null
const ACTION_RECIPE_BASE_RULES = {
  agentId: checkField(isAiAgentId),
  commandInputTemplate: checkField(isStr),
  agentArgs: checkField(isStr),
  surface: checkField(isActionSurface),
  resolvedChoiceSources: salvagePersistedFields({}),
  launchPreferencesYieldToAgentArgs: checkField((v) => v === true)
} as const
function salvageActionRecipe(value: unknown, actionId: string): SalvageResult<unknown> | null {
  if (!isActualPlainObject(value)) {
    return null
  }
  const isLaunch = isLaunchActionId(actionId)
  return salvagePersistedFields({
    ...ACTION_RECIPE_BASE_RULES,
    argumentChoices: (v) =>
      isLaunch ? salvageArgumentChoices(v, value.agentId, value.agentArgs) : null,
    launchPreferences: (v) =>
      isActualPlainObject(v) && isTuiAgent(v.agentId ?? (isLaunch ? undefined : value.agentId))
        ? (isLaunch ? salvageLaunchPrefsForLaunch : salvageLaunchPrefsForText)(v)
        : null
  })(value)
}

const salvageActionDefaultsMap = salvagePersistedMap(isAiActionId, salvageActionRecipe)
const AI_COMMON_SALVAGE_RULES = {
  enabled: checkField(isBool),
  agentId: checkField(isAiAgentId),
  selectedModelByAgent: salvageAgentStringMap,
  selectedModelByAgentByHost: salvageHostAgentStringMap,
  discoveredModelsByAgent: salvageAgentModelsMap,
  discoveredModelsByAgentByHost: salvagePersistedMap(anyKey, salvageAgentModelsMap),
  selectedThinkingByModel: salvagePlainStrMap,
  customAgentCommand: checkField(isStr)
} as const
const salvageCommitMessageAiFields = salvagePersistedFields<Partial<CommitMessageAiSettings>>({
  ...AI_COMMON_SALVAGE_RULES,
  customPrompt: checkField(isStr)
})
const salvageSourceControlAiFields = salvagePersistedFields<Partial<SourceControlAiSettings>>({
  ...AI_COMMON_SALVAGE_RULES,
  actions: salvageActionDefaultsMap,
  discoveredAtByAgentByHost: salvagePersistedMap(
    anyKey,
    salvagePersistedMap(isTuiAgent, checkField(isFiniteNumber))
  ),
  instructionsByOperation: salvagePersistedMap(isAiTextActionId, checkField(isStr)),
  modelOverridesByOperation: salvagePersistedMap(
    isAiTextActionId,
    salvagePersistedFields({
      selectedModelByAgent: salvageAgentStringMap,
      selectedModelByAgentByHost: salvageHostAgentStringMap,
      selectedThinkingByModel: salvagePlainStrMap
    })
  ),
  prCreationDefaults: salvagePersistedFields({
    draft: checkField(isBool),
    useTemplate: checkField(isBool),
    generateDetailsOnOpen: checkField(isBool),
    openAfterCreate: checkField(isBool)
  }),
  launchActionDefaults: salvageActionDefaultsMap
})

const salvageOptionalContainer = <T>(raw: unknown, salvage: Salvager<T>) =>
  raw === undefined
    ? { value: undefined, repaired: false }
    : (salvage(raw) ?? { value: undefined, repaired: true })
export const salvageLoadedCommitMessageAi = (raw: unknown) =>
  salvageOptionalContainer(raw, salvageCommitMessageAiFields)
export const salvageLoadedSourceControlAi = (raw: unknown) =>
  salvageOptionalContainer(raw, salvageSourceControlAiFields)
type OpaqueShape = { readonly [key: string]: OpaqueShape | true }
const CHOICE_SHAPE: OpaqueShape = { agentId: true, value: true }
const RECIPE_SHAPE: OpaqueShape = {
  ...Object.fromEntries(Object.keys(ACTION_RECIPE_BASE_RULES).map((k) => [k, true as const])),
  argumentChoices: { syntaxAgent: true, nodes: { '[]': { at: true, text: true } } },
  launchPreferences: {
    ...Object.fromEntries(Object.keys(LAUNCH_PREF_BASE_RULES).map((k) => [k, true as const])),
    modelSelection: { base: true, model: CHOICE_SHAPE, options: { '*': CHOICE_SHAPE } }
  }
}
const ACTION_MAP_SHAPE: OpaqueShape = Object.fromEntries(
  AI_ACTION_IDS.map((id) => [id, RECIPE_SHAPE])
)

function stripOpaqueKeys<T>(value: T, shape: OpaqueShape): T {
  return isActualPlainObject(value)
    ? salvageObjectEntries<T>(value, (key, entry) => {
        const slot = Object.hasOwn(shape, key) ? shape[key] : shape['*']
        return !slot
          ? null
          : slot === true
            ? undefined
            : { value: stripOpaqueKeys(entry, slot), repaired: false }
      })!.value
    : value
}

function restoreOpaqueKeys<T>(normalized: T, salvaged: unknown, shape: OpaqueShape): T {
  if (!isActualPlainObject(normalized) || !isActualPlainObject(salvaged)) {
    return normalized
  }
  let next: Record<string, unknown> | null = null
  for (const [key, rawVal] of Object.entries(salvaged)) {
    if (RESERVED_PROTOTYPE_KEYS.has(key)) {
      continue
    }
    const slot = Object.hasOwn(shape, key) ? shape[key] : shape['*']
    if (!slot) {
      ;(next ??= { ...normalized })[key] = rawVal
    } else if (slot !== true && Object.hasOwn(normalized, key)) {
      const restored = restoreOpaqueKeys(normalized[key], rawVal, slot)
      if (restored !== normalized[key]) {
        ;(next ??= { ...normalized })[key] = restored
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: re-attaches non-reserved opaque additions from validated persisted state.
  return (next as T) ?? normalized
}

export const stripOpaqueActionMapAdditions = <T>(actions: T): T =>
  stripOpaqueKeys(actions, ACTION_MAP_SHAPE)

/** Preserves opaque future actions/recipe fields that strict sourceControlAi normalization drops. */
export function restoreOpaqueSourceControlAiAdditions(
  normalized: SourceControlAiSettings,
  salvaged: Partial<SourceControlAiSettings> | undefined
): SourceControlAiSettings {
  if (!salvaged) {
    return normalized
  }
  const actions = restoreOpaqueKeys(normalized.actions, salvaged.actions, ACTION_MAP_SHAPE)
  const launchActionDefaults = restoreOpaqueKeys(
    normalized.launchActionDefaults,
    salvaged.launchActionDefaults,
    ACTION_MAP_SHAPE
  )
  return actions === normalized.actions && launchActionDefaults === normalized.launchActionDefaults
    ? normalized
    : { ...normalized, actions, launchActionDefaults }
}

/** Salvages valid VoiceSettings siblings on load, replacing only damaged fields with defaults. */
export function salvageLoadedVoiceSettings(
  raw: unknown,
  defaults: VoiceSettings,
  migratedDictation: Pick<VoiceSettings, 'dictationMode' | 'dictationHoldToRecord'>
): { voice: VoiceSettings; repaired: boolean } {
  const res = salvageObjectEntries<Record<string, unknown>>(raw, (key, value) => {
    if (key === 'dictationMode') {
      return value === 'toggle' || value === 'hold' || value === 'auto' ? undefined : null
    }
    if (key === 'dictationHoldToRecord') {
      return typeof value === 'boolean' ? undefined : null
    }
    if (key === 'dictationTerms') {
      return value === undefined ? null : salvageDictationTerms(value)
    }
    return !isVoiceFieldKey(key) || (value !== undefined && VOICE_FIELD_CHECKS[key](value))
      ? undefined
      : null
  })
  return res
    ? { voice: { ...defaults, ...res.value, ...migratedDictation }, repaired: res.repaired }
    : { voice: { ...defaults, ...migratedDictation }, repaired: raw !== undefined }
}

/** Salvages valid account entries from a persisted list without cloning healthy lists. */
export function salvageLoadedAccountList<T>(
  raw: unknown,
  salvageItem: Salvager<T>
): { accounts: T[]; repaired: boolean } {
  const salvaged = raw === undefined ? null : salvageArrayOf(salvageItem)(raw)
  return salvaged
    ? { accounts: salvaged.value, repaired: salvaged.repaired }
    : { accounts: [], repaired: raw !== undefined }
}

export {
  ACTION_MAP_SHAPE,
  VOICE_FIELD_CHECKS,
  anyKey,
  isBool,
  isNonEmptyStr,
  isNonNegNum,
  isNullOr,
  isNullOrStr,
  isOneOf,
  isStr,
  salvageCommitMessageAiFields,
  salvageSourceControlAiFields,
  type OpaqueShape,
  type Salvager,
  type ValueCheck
}
