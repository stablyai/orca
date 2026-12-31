import { cursorPickerModel } from './catalog-providers/agent-session-option-catalog-gemini-cursor'
import type { AgentSessionOptionCatalog } from './catalog-providers/agent-session-option-catalog-types'
import {
  discoveredModel,
  structuredAgentSessionOptionCatalog
} from './model-catalog/structured-agent-session-discovered-model'
import {
  createStructuredAgentSessionOptionRecord,
  replaceStructuredAgentSessionAnsweredValues,
  type StructuredAgentSessionOptionRecord
} from './reconciliation/structured-agent-session-option-state'
import {
  STRUCTURED_LAUNCH_OPTION_IDS,
  STRUCTURED_LAUNCH_SEED_OPTION_IDS
} from '../../native-chat/input/session-options/native-chat-session-option-defaults'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../agent-launch/permissions/agent-chat-permission-mode-option-id'
import type { AgentChatPermissionMode } from '../../agent-launch/permissions/agent-chat-permission-mode'
import {
  usesInstalledAgentModelCatalog,
  usesModelSpecificAcpEfforts
} from './model-catalog/agent-model-catalog-ownership'
import { dropStaleReportedFast, unpickedFastPolicy } from './selection/unpicked-fast-mode'
import {
  fillUnknownCatalogEfforts,
  enrichStructuredAgentEfforts
} from './model-catalog/agent-session-model-efforts'
import { structuredAgentSessionRememberedPickModel } from './selection/structured-agent-session-remembered-pick-model'
import { codexListedFastTier } from '../../native-chat/input/session-options/codex-chat-speed'
import { structuredAgentSessionDescribedModel } from './view/structured-agent-session-option-snapshot'
import type { SessionOptionValue } from '../../native-chat/input/native-chat-session-options'
import type {
  AgentSessionAcceptedInputSources,
  AgentSessionOptionsResult
} from './protocol/agent-session-options-result'
import type { AgentSessionChildPermissionFields } from './permissions/agent-session-status-permission-fields'
import type { AgentSessionModelCatalogResult } from '../agent-session-wire'
import { listingVerifiedModelIds } from './model-catalog/structured-agent-session-listing-verified-ids'
import {
  decodeStructuredAgentSessionOptionValue,
  encodeStructuredAgentSessionOptionValue
} from './selection/structured-agent-session-option-codec'

/** Child permission choices are live-host reports, absent on older hosts. */
export type StructuredAgentSessionOptionState = AgentSessionChildPermissionFields & {
  catalog: AgentSessionOptionCatalog | null
  /** Catalog provenance, independent of known input: seed offers no replacement models;
   * builtin enables static rows only after unavailable discovery. */
  catalogSource: 'seed' | 'builtin' | 'host' | 'live' | null
  /** Live-answer IDs verified by the agent’s listing; extra rows name the chat’s own model, not listed capabilities. Old hosts omit this. */
  verifiedModelIds?: readonly string[]
  record: StructuredAgentSessionOptionRecord
  optionsAnswerPresent?: true
  /** Accepted inputs were cleared while away and await the next options answer. */
  acceptedInputsStale?: true
  sessionNeverStarted?: boolean
  /** The view opened this chat as a new one; says so before the host's first answer does. */
  newChat?: true
  /** Latest catalog observation, separate from static old-host seed knowledge. */
  catalogNamesConfiguredModel?: boolean
  acceptedInputSources?: Partial<
    Record<keyof AgentSessionAcceptedInputSources, 'saved' | 'seeded' | 'policy' | 'picked'>
  >
  /** The last answer came from a host that marks no defaults, whose own tier rule it shows. */
  olderHost?: true
  /** Resumed chats show host defaults without sending them; new chats pin their shown default on first send. */
  defaultsUnsent?: true
  /** The permission mode the host or launch last stated; null shows no picker. */
  permissionMode: string | null
  /** Permission modes advertised by the host for dynamic/custom agents. */
  permissionModes?: readonly AgentChatPermissionMode[] | null
  interactionModeSupported?: boolean
  reportedPermissionMode?: string | null
  permissionOwnSupported?: boolean | null
  reportedEffort?: string
  savedModelSelector?: string
  cursorPicker?: ReturnType<typeof cursorPickerModel>
  /** The answering child's provider fallback; the model pill names it while `model` stays the selection. */
  fallbackModel?: string
  /** The host is still listing models; it only keeps a seed from settling to built-in, since controls follow their data. */
  listingInProgress?: boolean
  /** The latest listing failed because the agent isn't signed in, so no models can show yet. */
  catalogSignedOut?: boolean
  fastModeRestricted?: boolean
}

/** Seed definitions supply geometry; only accepted input or host inventory can name a model. */
export function createStructuredAgentSessionOptionState(
  agent = 'codex',
  seedCatalog?: AgentSessionOptionCatalog | null
): StructuredAgentSessionOptionState {
  return {
    catalog: seedCatalog ?? null,
    catalogSource: seedCatalog ? 'seed' : null,
    record: createStructuredAgentSessionOptionRecord(agent),
    acceptedInputSources: {},
    permissionMode: null
  }
}

/** A missing/failed/old-host list enables built-in controls but names no model until a host/session list does. */
export function settleStructuredAgentSessionBuiltinCatalog(
  state: StructuredAgentSessionOptionState,
  listingInProgress = state.listingInProgress
): StructuredAgentSessionOptionState {
  const catalogSource =
    state.catalogSource === 'seed' && !listingInProgress ? 'builtin' : state.catalogSource
  return catalogSource === state.catalogSource && state.listingInProgress === listingInProgress
    ? state
    : { ...state, catalogSource, listingInProgress }
}

/** Install models only; no record writes or committed picks until an options result confirms them. */
export function applyStructuredAgentSessionModelCatalog(
  state: StructuredAgentSessionOptionState,
  seed: AgentSessionOptionCatalog,
  catalog: AgentSessionModelCatalogResult,
  options: { newLaunch: boolean; coherentCatalog?: boolean }
): StructuredAgentSessionOptionState {
  const installed = usesInstalledAgentModelCatalog(state.record.agent, options.coherentCatalog)
  const listingInProgress = catalog.listingInProgress === true
  const catalogSignedOut = catalog.unavailable?.reason === 'notSignedIn'
  if (Boolean(state.catalogSignedOut) !== catalogSignedOut) {
    state = { ...state, catalogSignedOut }
  }
  const catalogNamesConfiguredModel =
    catalog.origin === 'unknown' || catalog.unavailable
      ? undefined
      : catalog.listingNamesConfiguredModel
  if (
    Boolean(state.listingInProgress) !== listingInProgress ||
    state.catalogNamesConfiguredModel !== catalogNamesConfiguredModel
  ) {
    state = { ...state, listingInProgress, catalogNamesConfiguredModel }
  }
  if (state.catalogSource === 'live' && !installed) {
    return enrichStructuredAgentEfforts(state, catalog)
  }
  const models =
    catalog.origin === 'unknown'
      ? []
      : catalog.models.map((model) =>
          discoveredModel(model, catalog.fastModeSupport?.supported === true, state.record.agent)
        )
  if (catalog.origin === 'unknown' || (!installed && models.length === 0)) {
    return settleStructuredAgentSessionBuiltinCatalog(state)
  }
  // Only new launches may name the listing default; use host evidence, or agent knowledge for old hosts. Reopened chats may retain another model.
  const namesDefault =
    options.newLaunch &&
    (catalog.listingNamesConfiguredModel ?? seed.hostListingNamesConfiguredModel === true)
  const verifiedModelIds = listingVerifiedModelIds(state.verifiedModelIds, catalog, models)
  return {
    ...state,
    // Real-listing defaults are nameable but provisional, never confirmed picks.
    catalog: {
      ...(state.catalogSource === 'live' ? (state.catalog ?? seed) : seed),
      models,
      ...(namesDefault ? { defaultModelIsCliDefault: true } : {})
    },
    ...(installed ? { verifiedModelIds } : {}),
    catalogSource: state.catalogSource === 'live' ? 'live' : 'host',
    acceptedInputSources: state.optionsAnswerPresent
      ? state.acceptedInputSources
      : {
          ...unpickedFastPolicy(state.record.agent),
          ...Object.fromEntries(
            Object.entries(state.acceptedInputSources ?? {}).filter(
              ([, source]) => source !== 'policy'
            )
          )
        }
  }
}

export function applyStructuredAgentSessionOptions(
  state: StructuredAgentSessionOptionState,
  seed: AgentSessionOptionCatalog,
  result: AgentSessionOptionsResult,
  /** Absent means this view did not start the chat, so listing defaults never become its own values. */
  launch: { newLaunch: boolean; coherentCatalog?: boolean } = { newLaunch: false }
): StructuredAgentSessionOptionState {
  const { current } = result
  let acceptedInputSources = current.acceptedInputSources
  const policyEffort = acceptedInputSources?.effort === 'policy'
  if (policyEffort) {
    acceptedInputSources = { ...acceptedInputSources }
    delete acceptedInputSources.effort
  }
  const installed = usesInstalledAgentModelCatalog(state.record.agent, launch.coherentCatalog)
  const keepCatalog = installed || result.modelsKnown === false
  let answeredCatalog = structuredAgentSessionOptionCatalog(seed, result, state.record.agent)
  if (usesModelSpecificAcpEfforts(state.record.agent)) {
    answeredCatalog = {
      ...answeredCatalog,
      models: fillUnknownCatalogEfforts(answeredCatalog.models, state.catalog?.models ?? [])
    }
  }
  // Catalog defaults supply picker context without claiming the chat chose them.
  replaceStructuredAgentSessionAnsweredValues(
    state.record,
    {
      ...(current.model ? { model: current.model } : {}),
      ...(!policyEffort && current.effort ? { effort: current.effort } : {}),
      ...(current.ultracode !== undefined ? { ultracode: current.ultracode } : {}),
      ...(current.fastMode !== undefined ? { fastMode: current.fastMode } : {}),
      ...(current.serviceTier ? { serviceTier: current.serviceTier } : {}),
      ...(current.interactionMode ? { interactionMode: current.interactionMode } : {})
    },
    (id) =>
      current.defaulted?.some((key) => key === id)
        ? 'default'
        : current.confirmed?.includes(id)
          ? 'reported'
          : id === 'serviceTier' && current.defaulted !== undefined
            ? 'applied'
            : 'dispatched',
    state.record.agent === 'codex' && current.defaulted !== undefined
  )
  return {
    ...state,
    optionsAnswerPresent: true,
    acceptedInputsStale: undefined,
    interactionModeSupported: current.interactionMode !== undefined,
    sessionNeverStarted: result.sessionNeverStarted,
    reportedEffort: state.record.agent === 'pi' ? current.reportedEffort : undefined,
    fallbackModel: state.record.agent === 'omp' ? current.answeringModel : current.fallbackModel,
    savedModelSelector: current.savedModelSelector,
    cursorPicker: state.record.agent === 'cursor' ? cursorPickerModel(result) : undefined,
    catalog: keepCatalog ? state.catalog : answeredCatalog,
    fastModeRestricted:
      installed &&
      result.fastModeSupport?.supported === false &&
      result.fastModeSupport.reason !== 'model-not-supported',
    catalogSource:
      result.modelsKnown === false
        ? state.catalogSource === 'live'
          ? 'host'
          : state.catalogSource
        : installed && state.catalogSource === 'seed'
          ? 'seed'
          : 'live',
    acceptedInputSources,
    olderHost: current.defaulted === undefined ? true : undefined,
    defaultsUnsent: current.defaulted !== undefined && !launch.newLaunch ? true : undefined,
    verifiedModelIds: keepCatalog
      ? state.verifiedModelIds
      : result.listedModelIds?.length
        ? result.listedModelIds
        : undefined,
    permissionMode: result.current.permissionMode ?? null,
    reportedPermissionMode: result.current.reportedPermissionMode
  }
}

export function commitStructuredAgentSessionOption(
  state: StructuredAgentSessionOptionState,
  id: string,
  value: string,
  origin: 'picked' | 'seeded' = 'picked'
): StructuredAgentSessionOptionState {
  if (id === 'model') {
    state = { ...state, fallbackModel: undefined }
  }
  if (id === 'model' || id === 'effort') {
    state = { ...state, reportedEffort: undefined }
  }
  if (id === AGENT_CHAT_PERMISSION_MODE_OPTION_ID) {
    return { ...state, permissionMode: value, reportedPermissionMode: undefined }
  }
  if (!state.catalog && id !== 'interactionMode') {
    return state
  }
  const decoded = decodeStructuredAgentSessionOptionValue(id, value)
  if (decoded === null) {
    return state
  }
  // Keep other picks after a model change; the host reconciles independent values.
  state.record.values[id] = { value: decoded, source: 'dispatched' }
  dropStaleReportedFast(state, id)
  return {
    ...state,
    acceptedInputSources:
      state.acceptedInputSources === undefined
        ? undefined
        : { ...state.acceptedInputSources, [id]: origin }
  }
}

export function commitStructuredAgentSessionOptionValues(
  state: StructuredAgentSessionOptionState,
  values: Readonly<Record<string, string>>,
  origin: 'picked' | 'seeded' = 'picked'
): StructuredAgentSessionOptionState {
  let next = state
  for (const id of STRUCTURED_LAUNCH_OPTION_IDS) {
    const value = values[id]
    if (value !== undefined) {
      next = commitStructuredAgentSessionOption(next, id, value, origin)
    }
  }
  return next
}

export type StructuredSessionOptionPick = {
  modelId: string
  optionId: string
  value: SessionOptionValue
  adoptModelAsLaunchDefault?: boolean
  fastServiceTier?: string
}

/** Persist only reseedable IDs, using provider-committed values after reconciliation. Effort-only picks adopt their controls’ model
 * because launch reads effort only under a stored model. Pre-commit state is valid: committed supplies changed model, record supplies unchanged model. */
export function structuredAgentSessionOptionPicks(
  state: StructuredAgentSessionOptionState,
  committed: Readonly<Record<string, string>>,
  existingChat = false
): StructuredSessionOptionPick[] {
  if (!state.catalog) {
    return []
  }
  const remembered = structuredAgentSessionRememberedPickModel(state, committed.model, existingChat)
  if (!remembered) {
    // The listed row identifies the Fast control without becoming a model pick.
    const row =
      state.record.agent === 'codex' &&
      committed.serviceTier === 'default' &&
      state.catalog.models.find(codexListedFastTier)
    const off = { optionId: 'serviceTier', value: 'default', adoptModelAsLaunchDefault: false }
    return row ? [{ modelId: row.id, ...off }] : []
  }
  return STRUCTURED_LAUNCH_SEED_OPTION_IDS.flatMap((optionId) => {
    const value = committed[optionId]
    if (value === undefined) {
      return []
    }
    const model =
      optionId === 'serviceTier' && structuredAgentSessionDescribedModel(state, remembered.modelId)
    const speed = model && { fastServiceTier: codexListedFastTier(model) }
    const decoded = decodeStructuredAgentSessionOptionValue(optionId, value)
    return decoded === null ||
      (typeof decoded === 'string' && !decoded.trim()) ||
      encodeStructuredAgentSessionOptionValue(optionId, decoded) === null
      ? []
      : [{ ...remembered, optionId, value: decoded, ...speed }]
  })
}
