import {
  normalizeDefaultTuiAgent,
  normalizeDisabledTuiAgents,
  TUI_AGENT_AUTO_PICK_ORDER
} from '../agent-launch/catalog/tui-agent-selection'
import { terminalAgentChoices } from '../agent-launch/choices/agent-launch-choices'
import { nativeChatPreferenceFor } from '../agent-launch/choices/structured-native-chat-launch-route'
import {
  isAgentChatPermissionMode,
  type AgentChatPermissionMode
} from '../agent-launch/permissions/agent-chat-permission-mode'
import { agentPermissionHasTerminalChoice } from '../agent-launch/permissions/tui-agent-permission-choice'
import {
  agentPickerChoiceSeeds,
  type AgentPickerDefaultSettings
} from '../agent-launch/picker/agent-launch-picker-defaults'
import type {
  NewTabAgentMenuRow,
  NewTabAgentMenuSettings
} from '../agent-launch/picker/agent-launch-picker-rows'
import {
  BOT_NATIVE_CHAT_AGENTS,
  BOT_NEW_AGENT_PRIORITY,
  isBotAgent,
  isBotNativeChatAgent,
  type BotAgent,
  type BotHomeMode
} from '../bot-types'
import { BotLaunchSchema, botLaunchFromChoices, type BotLaunch } from './bot-launch'

export type BotDefaultAgentSettings = AgentPickerDefaultSettings &
  Omit<NewTabAgentMenuSettings, 'defaultTuiAgent'> & {
    defaultTuiAgent?: string | null
  }

export type DefaultBotAgentSetup = {
  homeMode: BotHomeMode
  agent: BotAgent | undefined
  launch?: BotLaunch
  permissionMode?: AgentChatPermissionMode
}

type MenuRowObservation =
  | { state: 'loading' }
  | {
      state: 'settled'
      rows: readonly NewTabAgentMenuRow[]
      detection: { detectedIds: readonly string[] | null }
    }

function hasExplicitBotSurfaceSettings(
  settings: BotDefaultAgentSettings | null | undefined
): boolean {
  return (
    settings?.agentDefaultSurface !== undefined ||
    (settings?.nativeChatProviders !== undefined &&
      Object.values(settings.nativeChatProviders).some((value) => typeof value === 'boolean'))
  )
}

export function resolveConfiguredBotHomeMode(
  agent: BotAgent | undefined,
  settings: BotDefaultAgentSettings | null | undefined,
  model?: MenuRowObservation
): BotHomeMode {
  if (agent && !isBotNativeChatAgent(agent)) {
    return 'cli'
  }
  if (agent) {
    const providerOverride = settings?.nativeChatProviders?.[agent]
    if (typeof providerOverride === 'boolean') {
      return providerOverride ? 'ui' : 'cli'
    }
  }
  if (settings?.agentDefaultSurface === 'chat') {
    return 'ui'
  }
  if (settings?.agentDefaultSurface === 'terminal') {
    return 'cli'
  }
  if (model?.state === 'settled') {
    const own = agent ? model.rows.filter((row) => row.agent === agent) : model.rows
    if (own.some((row) => row.kind === 'chat' || row.kind === 'chat-unavailable')) {
      return 'ui'
    }
    if (own.some((row) => row.kind === 'cli' || row.kind === 'terminal')) {
      return 'cli'
    }
  }
  return 'cli'
}

function validBotLaunch(
  choices: Parameters<typeof botLaunchFromChoices>[0]
): BotLaunch | undefined {
  const candidate = botLaunchFromChoices(choices)
  return candidate && BotLaunchSchema.safeParse(candidate).success ? candidate : undefined
}

export function resolveBotAgentLaunchDefaults(
  agent: BotAgent,
  homeMode: BotHomeMode,
  settings: BotDefaultAgentSettings | null | undefined
): { launch?: BotLaunch; permissionMode?: AgentChatPermissionMode } {
  const seeds = agentPickerChoiceSeeds(agent, settings)
  if (homeMode === 'ui') {
    const launch = validBotLaunch({
      ...(seeds.structured.model ? { model: seeds.structured.model } : {}),
      options: seeds.structured.options
    })
    const permissionMode = isAgentChatPermissionMode(seeds.structured.permissionMode)
      ? seeds.structured.permissionMode
      : undefined
    return { ...(launch ? { launch } : {}), ...(permissionMode ? { permissionMode } : {}) }
  }
  const terminal = terminalAgentChoices(agent, seeds.terminal)
  const launch = validBotLaunch({
    ...(terminal.model ? { model: terminal.model } : {}),
    ...(terminal.options ? { options: terminal.options } : {})
  })
  const permissionMode =
    isAgentChatPermissionMode(terminal.permissionMode) &&
    agentPermissionHasTerminalChoice(agent, terminal.permissionMode)
      ? terminal.permissionMode
      : undefined
  return { ...(launch ? { launch } : {}), ...(permissionMode ? { permissionMode } : {}) }
}

function pickPriorityBotAgent(
  choices: readonly BotAgent[],
  mode: BotHomeMode,
  rows: readonly NewTabAgentMenuRow[]
): BotAgent | undefined {
  if (choices.length === 0) {
    return undefined
  }
  const fromRow = rows.find(
    (row) =>
      isBotAgent(row.agent) &&
      choices.includes(row.agent) &&
      (mode === 'ui'
        ? row.kind === 'chat' && !row.setup
        : row.kind === 'cli' || row.kind === 'terminal')
  )?.agent
  if (fromRow && isBotAgent(fromRow)) {
    return fromRow
  }
  return (
    (mode === 'cli'
      ? TUI_AGENT_AUTO_PICK_ORDER.find(
          (agent): agent is BotAgent => isBotAgent(agent) && choices.includes(agent)
        )
      : undefined) ?? BOT_NEW_AGENT_PRIORITY.find((agent) => choices.includes(agent))
  )
}

function isCheckFailedInstalledUiAgent(
  agent: BotAgent,
  mode: BotHomeMode,
  model: Extract<MenuRowObservation, { state: 'settled' }>
): boolean {
  return (
    mode === 'ui' &&
    isBotNativeChatAgent(agent) &&
    (model.detection.detectedIds?.includes(agent) ?? false) &&
    model.rows.some(
      (row) =>
        row.agent === agent && row.kind === 'chat-unavailable' && row.reason === 'check-failed'
    )
  )
}

function buildResolvedSetup(
  homeMode: BotHomeMode,
  agent: BotAgent | undefined,
  settings: BotDefaultAgentSettings | null | undefined
): DefaultBotAgentSetup {
  return agent
    ? { homeMode, agent, ...resolveBotAgentLaunchDefaults(agent, homeMode, settings) }
    : { homeMode, agent: undefined }
}

export function resolveDefaultBotAgentSetupWithChoices(
  settings: BotDefaultAgentSettings | null | undefined,
  model: MenuRowObservation | undefined,
  choicesForMode: (mode: BotHomeMode) => readonly BotAgent[]
): DefaultBotAgentSetup {
  const disabled = new Set(normalizeDisabledTuiAgents(settings?.disabledTuiAgents))
  const rawPreferred = normalizeDefaultTuiAgent(settings?.defaultTuiAgent)
  const preferred =
    rawPreferred &&
    rawPreferred !== 'blank' &&
    !disabled.has(rawPreferred) &&
    isBotAgent(rawPreferred)
      ? rawPreferred
      : undefined

  if (preferred) {
    const mode = resolveConfiguredBotHomeMode(preferred, settings, model)
    if (!model || model.state === 'loading') {
      return buildResolvedSetup(mode, preferred, settings)
    }
    if (
      choicesForMode(mode).includes(preferred) ||
      isCheckFailedInstalledUiAgent(preferred, mode, model)
    ) {
      return buildResolvedSetup(mode, preferred, settings)
    }
    const otherMode: BotHomeMode = mode === 'cli' ? 'ui' : 'cli'
    if (choicesForMode(otherMode).includes(preferred)) {
      return buildResolvedSetup(otherMode, preferred, settings)
    }
  }

  const explicitSurface = hasExplicitBotSurfaceSettings(settings)
  const uiPreferredAgents = BOT_NATIVE_CHAT_AGENTS.filter(
    (agent) => !disabled.has(agent) && nativeChatPreferenceFor(settings, agent)
  )
  const enabledAutoOrder = TUI_AGENT_AUTO_PICK_ORDER.filter(
    (agent): agent is BotAgent => !disabled.has(agent) && isBotAgent(agent)
  )
  const loadingFallback: DefaultBotAgentSetup = {
    homeMode: settings?.agentDefaultSurface === 'chat' ? 'ui' : 'cli',
    agent: undefined
  }

  if (!model || model.state === 'loading') {
    if (rawPreferred === 'blank') {
      const firstUi =
        explicitSurface && uiPreferredAgents.length > 0
          ? (TUI_AGENT_AUTO_PICK_ORDER.find((agent): agent is (typeof uiPreferredAgents)[number] =>
              uiPreferredAgents.some((entry) => entry === agent)
            ) ?? uiPreferredAgents[0])
          : undefined
      return firstUi ? buildResolvedSetup('ui', firstUi, settings) : loadingFallback
    }
    const first = enabledAutoOrder[0]
    return first
      ? buildResolvedSetup(resolveConfiguredBotHomeMode(first, settings, model), first, settings)
      : loadingFallback
  }

  const uiChoices = choicesForMode('ui')
  const cliChoices = choicesForMode('cli')

  if (rawPreferred !== 'blank') {
    for (const agent of enabledAutoOrder) {
      const mode = resolveConfiguredBotHomeMode(agent, settings, model)
      if (
        choicesForMode(mode).includes(agent) ||
        isCheckFailedInstalledUiAgent(agent, mode, model)
      ) {
        return buildResolvedSetup(mode, agent, settings)
      }
    }
    for (const agent of enabledAutoOrder) {
      const mode = resolveConfiguredBotHomeMode(agent, settings, model)
      const otherMode: BotHomeMode = mode === 'cli' ? 'ui' : 'cli'
      if (choicesForMode(otherMode).includes(agent)) {
        return buildResolvedSetup(otherMode, agent, settings)
      }
    }
  } else if (explicitSurface && uiPreferredAgents.length > 0) {
    const preferredUi = TUI_AGENT_AUTO_PICK_ORDER.find(
      (agent): agent is (typeof uiPreferredAgents)[number] =>
        uiPreferredAgents.some((entry) => entry === agent) &&
        (uiChoices.includes(agent) || isCheckFailedInstalledUiAgent(agent, 'ui', model))
    )
    if (preferredUi) {
      return buildResolvedSetup('ui', preferredUi, settings)
    }
    if (settings?.agentDefaultSurface === 'chat') {
      const anyUi = pickPriorityBotAgent(uiChoices, 'ui', model.rows)
      if (anyUi) {
        return buildResolvedSetup('ui', anyUi, settings)
      }
    }
  }

  if (!explicitSurface) {
    const readyChat = model.rows.find(
      (row) =>
        row.kind === 'chat' && !row.setup && isBotAgent(row.agent) && uiChoices.includes(row.agent)
    )?.agent
    if (readyChat && isBotAgent(readyChat)) {
      return buildResolvedSetup('ui', readyChat, settings)
    }
  }
  const fallbackModes: readonly [BotHomeMode, BotHomeMode] =
    settings?.agentDefaultSurface === 'chat' ? ['ui', 'cli'] : ['cli', 'ui']
  for (const mode of fallbackModes) {
    const picked = pickPriorityBotAgent(mode === 'ui' ? uiChoices : cliChoices, mode, model.rows)
    if (picked) {
      return buildResolvedSetup(mode, picked, settings)
    }
  }
  const emptyHostAgent = preferred ?? (rawPreferred !== 'blank' ? enabledAutoOrder[0] : undefined)
  const emptyHostMode: BotHomeMode = emptyHostAgent
    ? resolveConfiguredBotHomeMode(emptyHostAgent, settings, model)
    : settings?.agentDefaultSurface === 'chat' ||
        (!explicitSurface &&
          model.rows.some((row) => row.kind === 'chat' || row.kind === 'chat-unavailable'))
      ? 'ui'
      : 'cli'
  return { homeMode: emptyHostMode, agent: undefined }
}
