import type * as z from 'zod'
import type { GlobalSettings } from '../../settings/global-settings-types'
import type { SettingsUpdate } from './client-settings-params'
import { normalizeNewTabMenuLayout } from '../../new-tab-menu/new-tab-menu-layout'
import { normalizePRAutoRefreshCadence } from '../../source-control/hosted-review/review-refresh-policy'
import { normalizeSourceControlGroupOrder } from '../../source-control/listing/source-control-group-order'
import { TERMINAL_DEFAULT_WORD_SEPARATOR } from '../../terminal/input/terminal-word-separator'
import { normalizeDesktopTerminalScrollbackRows } from '../../terminal/replay/terminal-scrollback-policy'
import { TASK_PROVIDERS } from '../../work-items/task-providers'

type UpdateReplyChoice<K> = K extends keyof z.output<typeof SettingsUpdate>
  ? { leftOutOfUpdateReply?: never }
  : {
      /** Say `true` for a new setting: browsers from before #90468 copy settings they do not know from
       *  update replies over their own. `false` is only for those already sent. */
      leftOutOfUpdateReply: boolean
    }

export type ClientReadableSetting<K extends keyof GlobalSettings> = UpdateReplyChoice<K> & {
  /** What clients receive for the saved value, which can be missing or damaged. */
  read: (saved: GlobalSettings[K] | undefined) => GlobalSettings[K]
  /** Main ignores a value from this computer's window that is not true or false. */
  windowMustSendBoolean?: NonNullable<GlobalSettings[K]> extends boolean ? true : never
}

const ON_UNLESS_OFF = { read: (saved: boolean | undefined) => saved !== false }
const OFF_UNLESS_ON = { read: (saved: boolean | undefined) => saved === true }

import { declaredFor } from '../../settings/declared-settings'

function declared<K extends string, const LeftOut extends boolean>(
  defaults: Record<K, boolean>,
  leftOutOfUpdateReply: LeftOut
) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the same keys, each with a reader for its default.
  return Object.fromEntries(
    Object.entries(defaults).map(([key, byDefault]) => [
      key,
      { ...(byDefault ? ON_UNLESS_OFF : OFF_UNLESS_ON), leftOutOfUpdateReply }
    ])
  ) as Record<K, typeof ON_UNLESS_OFF & { leftOutOfUpdateReply: LeftOut }>
}

/**
 * Settings a phone or paired client reads from this host, each worked out from its own saved value.
 * They are sent in this order. One that needs more than its own value belongs in
 * `RuntimeClientSettingsController.get()` instead.
 */
export const CLIENT_READABLE_SETTINGS = {
  agentStatusHooksEnabled: ON_UNLESS_OFF,
  claudeSubagentNavigationEnabled: ON_UNLESS_OFF,
  // Phones honor this Copy option; a host too old to send it means on (#19770).
  terminalCopyTrimsGutter: { ...ON_UNLESS_OFF, leftOutOfUpdateReply: false },
  terminalScrollOnUserInput: { ...ON_UNLESS_OFF, leftOutOfUpdateReply: true },
  // Phones size their terminal scrollback and word selection the way this desktop's terminals do.
  terminalScrollbackRows: {
    read: normalizeDesktopTerminalScrollbackRows,
    leftOutOfUpdateReply: false
  },
  terminalWordSeparator: {
    read: (saved) => saved ?? TERMINAL_DEFAULT_WORD_SEPARATOR,
    leftOutOfUpdateReply: false
  },
  defaultTaskSource: { read: (saved) => saved ?? 'github' },
  defaultTaskViewPreset: { read: (saved) => saved ?? 'issues' },
  visibleTaskProviders: { read: (saved) => saved ?? [...TASK_PROVIDERS] },
  defaultRepoSelection: { read: (saved) => saved ?? null },
  // Persisted settings can violate the paired client's string-array contract.
  defaultLinearTeamSelection: {
    read: (saved) =>
      Array.isArray(saved) ? saved.filter((id): id is string => typeof id === 'string') : null
  },
  // Settings from hosts older than the Azure DevOps task views lack these.
  azureDevOpsTeamSelection: { read: (saved) => saved ?? null },
  azureDevOpsViewSelection: { read: (saved) => saved ?? null },
  azureDevOpsBacklogColumnWidths: { read: (saved) => saved ?? null },
  githubProjects: { read: (saved) => saved },
  experimentalNewWorktreeCardStyle: OFF_UNLESS_ON,
  experimentalWorktreeCardV2: OFF_UNLESS_ON,
  skillsPageAvailable: { ...OFF_UNLESS_ON, leftOutOfUpdateReply: false },
  worktreeCardStyleInSettings: { ...OFF_UNLESS_ON, leftOutOfUpdateReply: false },
  worktreeCardDetailsRow: ON_UNLESS_OFF,
  compactWorktreeCards: OFF_UNLESS_ON,
  showPinnedWorktreesInGroups: { ...OFF_UNLESS_ON, leftOutOfUpdateReply: true },
  minimaxGroupId: { read: (saved) => saved ?? '' },
  minimaxUsageModels: { read: (saved) => saved ?? 'general' },
  minimaxEndpoint: { read: (saved) => saved ?? 'overseas' },
  zcodePlanSite: { read: (saved) => saved ?? 'zai' },
  prBotAuthorOverrides: { read: (saved) => saved ?? [] },
  // Paired clients order their Source Control lists the way this desktop does.
  sourceControlGroupOrder: {
    read: normalizeSourceControlGroupOrder,
    leftOutOfUpdateReply: false
  },
  sourceControlCompareAgainstUpstream: { ...OFF_UNLESS_ON, leftOutOfUpdateReply: false },
  prAutoRefresh: { read: normalizePRAutoRefreshCadence },
  // Phones name a workspace made from a Jira issue the way this desktop does.
  jiraIssueKeyCasing: {
    read: (saved) => (saved === 'preserve' ? 'preserve' : 'lowercase'),
    leftOutOfUpdateReply: true
  },
  ...declared(declaredFor('read-and-in-update-reply'), false),
  ...declared(declaredFor('read'), true),
  // Paired clients render the same + menu customization they can edit.
  newTabMenuLayout: { read: normalizeNewTabMenuLayout },
  floatingTerminalNewTabMenuLayout: { read: normalizeNewTabMenuLayout },
  nativeChatTurnDiffSummary: {
    ...ON_UNLESS_OFF,
    leftOutOfUpdateReply: true,
    windowMustSendBoolean: true
  },
  nativeChatLinkBareGitHubReferences: {
    ...ON_UNLESS_OFF,
    leftOutOfUpdateReply: true,
    windowMustSendBoolean: true
  }
} as const satisfies { readonly [K in keyof GlobalSettings]?: ClientReadableSetting<K> }

type Declared = typeof CLIENT_READABLE_SETTINGS
type KeyFlagged<Flag extends string> = {
  [K in keyof Declared]: Declared[K] extends Readonly<Record<Flag, true>> ? K : never
}[keyof Declared]

export type ClientReadableSettingKey = keyof Declared
export type ClientReadableSettings = Pick<GlobalSettings, ClientReadableSettingKey>
export type SettingLeftOutOfUpdateReply = KeyFlagged<'leftOutOfUpdateReply'>
