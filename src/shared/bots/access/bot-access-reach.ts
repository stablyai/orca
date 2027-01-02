// Who can ask a bot, what that lets them reach through it, and what to change before sharing it.
// One owner for every Who can ask surface (setup dialogs, connector rows, the phone); each side words it
// from BOT_ACCESS_COPY.
import {
  newChatPermissionMode,
  type AgentChatPermissionChoice,
  type AgentChatPermissionMode
} from '../../agent-launch/permissions/agent-chat-permission-mode'
import { chatAsksNoApprovals } from '../../agent-launch/permissions/agent-chat-permission-support'
import type { Bot } from '../../bot-types'
import type { BotAccessCopyId } from './bot-access-copy'
import type { GoogleAccountView } from '../../google/google-connect-types'
import type { GoogleService } from '../../google/google-scopes'

/** The permission new bot conversations start in; null when this side can't know it (the agent's own
 *  settings, or an app default the phone can't read). */
export type BotStartingPermission = {
  mode: AgentChatPermissionMode | null
  /** The owner picked a mode this agent doesn't offer, so it starts in Ask (savedChatPermissionMode). */
  fellBackFrom: AgentChatPermissionMode | null
  /** The agent asks no approvals, so no other mode can be set. */
  fixed?: true
}

/** As bot-chat-session starts a conversation: the bot's own mode, else the app's new-chat choice. */
export function botStartingPermission(
  bot: { agent: string; permissionMode?: Bot['permissionMode'] },
  appDefault: AgentChatPermissionChoice | null
): BotStartingPermission {
  if (chatAsksNoApprovals(bot.agent)) {
    return { mode: 'full-access', fellBackFrom: null, fixed: true }
  }
  if (bot.permissionMode) {
    const mode = newChatPermissionMode(bot.agent, bot.permissionMode)
    const effective = mode === 'own' ? null : mode
    return {
      mode: effective,
      fellBackFrom:
        effective !== null && effective !== bot.permissionMode ? bot.permissionMode : null
    }
  }
  return { mode: appDefault === 'own' ? null : appDefault, fellBackFrom: null }
}

export type BotAccessApprovers = 'asker' | 'owner' | 'people-only'

/** The lines under a permission, in order: the fallback, Codex's sandbox (only Codex sets one), the caveat. */
export function botPermissionNotes(
  agent: string,
  permission: BotStartingPermission,
  approvers: BotAccessApprovers = 'asker'
): BotAccessCopyId[] {
  const { mode } = permission
  const notes: BotAccessCopyId[] = []
  if (permission.fellBackFrom) {
    notes.push('permissionFellBack')
  }
  if (agent === 'codex' && mode) {
    notes.push(
      mode === 'full-access' ? 'codexNoSandbox' : mode === 'auto' ? 'codexOwnSandbox' : 'codexAsk'
    )
  }
  // Approvals are answered in the thread by whoever asked, except apps and group-only askers (owner only).
  // Full access and Don't ask never prompt, so there is no approval to answer.
  if (mode !== 'full-access' && mode !== 'dont-ask') {
    notes.push(
      approvers === 'owner'
        ? 'onlyYouApprove'
        : approvers === 'people-only'
          ? 'peopleOrOwnerApprove'
          : 'whoeverAskedApproves'
    )
  }
  return notes
}

export type BotAccessConnector =
  | 'linear'
  | 'slack'
  | 'github'
  | 'discord'
  | 'teams'
  | 'telegram'
  | 'lark'
  | 'plugin'

export type BotReachLine =
  | { kind: 'computer' }
  | { kind: 'permission'; permission: BotStartingPermission; notes: BotAccessCopyId[] }
  | { kind: 'connector'; connector: BotAccessConnector }
  /** `area` null: Google is on, but this side can't read which services it allows. */
  | { kind: 'google'; area: GoogleReachArea | null }

export type GoogleReachArea = 'email' | 'calendar' | 'drive' | 'docs' | 'sheets'

const GOOGLE_AREAS: Partial<Record<GoogleService, GoogleReachArea>> = {
  gmail: 'email',
  calendar: 'calendar',
  drive: 'drive',
  docs: 'docs',
  sheets: 'sheets'
}

/** What a bot with Google on reaches: only services ready on a connected account, each on its own,
 *  since a sign-in picks them and each API reports its own readiness. */
export function googleReachAreas(
  accounts: readonly Pick<GoogleAccountView, 'status' | 'services'>[]
): GoogleReachArea[] {
  const ready = new Set(
    accounts
      .filter((account) => account.status === 'connected')
      .flatMap((account) =>
        account.services.filter((entry) => entry.state === 'ready').map((entry) => entry.service)
      )
      .map((service) => GOOGLE_AREAS[service])
  )
  return (['email', 'calendar', 'drive', 'docs', 'sheets'] as const).filter((area) =>
    ready.has(area)
  )
}

/** What anyone who can ask the bot reaches through it. `google`: the areas it reaches; [] for none;
 *  null when Google is on but this side can't tell which (the phone). */
export function botAccessReach(input: {
  agent: string
  permission: BotStartingPermission
  connector: BotAccessConnector | null
  google: readonly GoogleReachArea[] | null
  approvers?: BotAccessApprovers
}): BotReachLine[] {
  return [
    { kind: 'computer' },
    {
      kind: 'permission',
      permission: input.permission,
      notes: botPermissionNotes(input.agent, input.permission, input.approvers)
    },
    ...(input.connector ? [{ kind: 'connector' as const, connector: input.connector }] : []),
    ...(input.google === null
      ? [{ kind: 'google' as const, area: null }]
      : input.google.map((area) => ({ kind: 'google' as const, area })))
  ]
}

export const GOOGLE_REACH_COPY: Record<GoogleReachArea | 'unknown', BotAccessCopyId> = {
  email: 'reachGoogleEmail',
  calendar: 'reachGoogleCalendar',
  drive: 'reachGoogleDrive',
  docs: 'reachGoogleDocs',
  sheets: 'reachGoogleSheets',
  unknown: 'reachGoogleUnknown'
}

export const CONNECTOR_REACH_COPY: Record<BotAccessConnector, BotAccessCopyId> = {
  linear: 'reachLinear',
  slack: 'reachSlack',
  github: 'reachGitHub',
  discord: 'reachDiscord',
  teams: 'reachTeams',
  telegram: 'reachTelegram',
  lark: 'reachLark',
  plugin: 'reachChatApp'
}

/** The access confirm's line for the connector itself. */
export const CONNECTOR_CONFIRM_COPY: Record<BotAccessConnector, BotAccessCopyId> = {
  ...CONNECTOR_REACH_COPY,
  linear: 'confirmLinear',
  github: 'confirmGitHub'
}

/** One line of the desktop's access confirm: shorter than a reach line, with no detail under it. */
export type BotAccessConfirmRow =
  | { kind: 'computer' }
  /** Full access: nothing waits for an approval. */
  | { kind: 'no-approvals' }
  /** Don't ask: acts within its allowed tools; everything else is denied without prompting. */
  | { kind: 'allow-list-only' }
  /** A starting mode this side can't read: it may never ask. */
  | { kind: 'may-skip-approvals' }
  /** Ask or Auto: whoever asked answers its prompts. */
  | { kind: 'approves' }
  /** Google is on: one row for every area it reaches. */
  | { kind: 'google' }
  | { kind: 'connector'; connector: BotAccessConnector }

/** The access confirm's tone and rows, at most four. `high` (red) when the setup reaches far: Full
 *  access, a starting mode this side can't read (it may never ask), or Google; else `medium` (amber). */
export function botAccessConfirm(input: {
  permission: BotStartingPermission
  /** None where the bot can't work in it there yet. */
  connector: BotAccessConnector | null
  google: boolean
}): { tone: 'high' | 'medium'; rows: BotAccessConfirmRow[] } {
  const { mode } = input.permission
  const tone = mode === 'full-access' || mode === null || input.google ? 'high' : 'medium'
  return {
    tone,
    rows: [
      { kind: 'computer' },
      {
        kind:
          mode === 'full-access'
            ? 'no-approvals'
            : mode === 'dont-ask'
              ? 'allow-list-only'
              : mode === null
                ? 'may-skip-approvals'
                : 'approves'
      },
      ...(input.google ? [{ kind: 'google' as const }] : []),
      ...(input.connector ? [{ kind: 'connector' as const, connector: input.connector }] : [])
    ]
  }
}

type BotAccessFix = 'google-off' | 'only-me' | 'ask-for-approval'

type BotAccessAdvice = {
  /** Someone else can ask, and the setup reaches far: Full access, or Google on and signed in. */
  open: boolean
  fixes: BotAccessFix[]
}

/** Advice only once someone else can ask and the setup is open.
 *  `google`: Google reaches something through the bot (or may, where that can't be read). */
export function botAccessAdvice(input: {
  others: number
  permission: BotStartingPermission
  google: boolean
  /** The surface can turn Google off (the phone can't). */
  canTurnOffGoogle?: boolean
}): BotAccessAdvice {
  const { mode } = input.permission
  const open = input.others > 0 && (mode === 'full-access' || input.google)
  if (!open) {
    return { open, fixes: [] }
  }
  const fixes: BotAccessFix[] = []
  // Don't ask refuses unlisted tools rather than prompting, so fewer people can ask is the first fix.
  if (mode === 'dont-ask') {
    fixes.push('only-me')
  }
  if (input.google && input.canTurnOffGoogle !== false) {
    fixes.push('google-off')
  }
  // Unknown counts: a starting mode we can't read may never ask.
  if (!input.permission.fixed && (mode === null || mode === 'full-access' || mode === 'auto')) {
    fixes.push('ask-for-approval')
  }
  return { open, fixes }
}

type CopyLine = { id: BotAccessCopyId; values: Record<string, string | number> }

/** The summary's two lines, as copy ids and the names they fill. */
export function botAccessSummary(others: readonly string[]): { who: CopyLine; control: CopyLine } {
  if (others.length === 0) {
    return { who: { id: 'summaryOnlyYou', values: {} }, control: { id: 'controlNone', values: {} } }
  }
  const control: CopyLine =
    others.length === 1
      ? { id: 'controlOne', values: { person: others[0] } }
      : { id: 'controlMany', values: {} }
  if (others.length === 1) {
    return { who: { id: 'summaryOne', values: { person: others[0] } }, control }
  }
  if (others.length <= 3) {
    return {
      who: {
        id: 'summarySome',
        values: { people: others.slice(0, -1).join(', '), last: others.at(-1)! }
      },
      control
    }
  }
  return { who: { id: 'summaryMany', values: { count: others.length } }, control }
}
