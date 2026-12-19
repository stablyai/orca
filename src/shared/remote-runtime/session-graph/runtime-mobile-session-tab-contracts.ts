import type { AgentStatusEntry } from '../../agent-status/contracts/agent-status-types'
import type {
  BrowserCertificateFailure,
  BrowserLoadError
} from '../../browser/workspaces/browser-workspace-types'
import type { RuntimeBrowserPlacement } from '../../browser/client-hosting/runtime-browser-placement'
import type { TerminalColorOverrides } from '../../terminal-themes/terminal-color-overrides'
import type { TerminalLayoutSnapshot, TerminalTab } from '../../workspace-layout/terminal-tab-types'
import type { TuiAgent } from '../../agent-launch/catalog/tui-agent'
import type { SessionOptionValue } from '../../native-chat/input/native-chat-session-options'
import type { StructuredAgentId } from '../../agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { TabReference } from '../../tab-reference/tab-reference'

export type MobileTabReferenceFields = {
  /** The host's real desktop tab identity; older hosts omit it and mobile hides Copy tab ID. */
  tabReference?: TabReference
  /** Host provenance used to clear stale layout guesses without discarding admission proof. */
  tabReferenceSource?: 'layout' | 'admission'
}

export type RuntimeMobileSessionTerminalTab = MobileTabReferenceFields & {
  type: 'terminal'
  id: string
  title: string
  /** Host manual title; absent on old hosts preserves the client record, whereas null clears it. */
  customTitle?: string | null
  quickCommandLabel?: string | null
  /** Window-to-main names ranked above live titles; generatedTitle is sent only when enabled. */
  aiVaultTitle?: TerminalTab['aiVaultTitle']
  /** The publishing window resolves this surface's session name, so aiVaultTitle (null clears) is authoritative. Headless and older hosts omit it; their saved names are only cache. */
  resolvesSessionTitle?: true
  generatedTitle?: string | null
  parentTabId: string
  leafId: string
  ptyId?: string | null
  /** Host-owned PTY incarnation used to fence remote identity observations. */
  incarnationId?: string | null
  terminalTheme?: RuntimeMobileTerminalTheme
  /** Same-build renderer graph input; main never returns this in client frames. */
  statusSuppressionTitle?: string
  agentStatus?: AgentStatusEntry | null
  /** The desktop Agents list says this tab's agent has an unread turn. Phones only; hosts with no verdict omit it. */
  unread?: true
  /** Turn timestamp the unread mark covers, so a late read ack cannot clear a newer turn. */
  unreadAt?: number
  /** Event-only lead-turn end time for paired clients; never persisted in AgentStatusEntry. */
  turnCompletedAt?: number
  launchAgent?: TuiAgent
  /** Whether the host's launch owner attests that the Orca launch it admitted still runs here; older hosts omit it. */
  launchAttested?: boolean
  startupCwd?: string
  parentLayout?: TerminalLayoutSnapshot
  color?: string | null
  isPinned?: boolean
  viewMode?: 'terminal' | 'chat'
  launchDraft?: string
  launchDraftCreatedAt?: number
  /** Options Orca launched this agent with, sent only until its process is typed into; older hosts omit it. */
  appliedSessionOptions?: Record<string, SessionOptionValue>
  isActive: boolean
}

export type RuntimeMobileTerminalTheme = {
  mode: 'dark' | 'light'
  theme: TerminalColorOverrides
  /** Optional desktop contrast override (#10754); absent uses the client’s background-luminance floor. */
  minimumContrastRatio?: number
}

export type RuntimeMobileSessionMarkdownTab = MobileTabReferenceFields & {
  type: 'markdown'
  id: string
  title: string
  filePath: string
  relativePath: string
  language: 'markdown'
  mode: 'edit' | 'markdown-preview'
  isDirty: boolean
  isActive: boolean
  sourceFileId: string
  sourceFilePath: string
  sourceRelativePath: string
  /** Set by a desktop for a "New Markdown" document not yet named; hosts and phones before it omit it. */
  isUntitled?: true
  documentVersion: string
  color?: string | null
  isPinned?: boolean
  /** The paired server the file lives on. Its publisher sets it; runtimes strip it before serving. */
  hostRuntimeEnvironmentId?: string
}

export type RuntimeMobileSessionFileTab = MobileTabReferenceFields & {
  type: 'file'
  id: string
  title: string
  filePath: string
  relativePath: string
  language: string
  mode?: 'edit' | 'diff'
  diffSource?: 'staged' | 'unstaged'
  oldPath?: string
  isDirty: boolean
  color?: string | null
  isPinned?: boolean
  isActive: boolean
  /** The paired server the file lives on. Its publisher sets it; runtimes strip it before serving. */
  hostRuntimeEnvironmentId?: string
}

export type RuntimeMobileSessionBrowserClientHost = {
  /** Null when the server no longer knows the desktop's name. */
  deviceName: string | null
  /** The desktop disconnected; the page stays listed so it can still be closed. */
  offline?: true
}

export type RuntimeMobileSessionBrowserTab = MobileTabReferenceFields & {
  type: 'browser'
  id: string
  title: string
  browserWorkspaceId: string
  browserPageId: string | null
  /** Runtime-confirmed page id for merging into a layout tab's reference; not a tabReference on its own. */
  confirmedBrowserPageId?: string
  browserProfileId?: string
  executionHostKey?: string
  placement?: RuntimeBrowserPlacement
  /** The paired desktop showing this client-placed page, for clients that list it but can't stream it. */
  clientHost?: RuntimeMobileSessionBrowserClientHost
  url: string
  /** Current runtime initialization disposition; never saved or echoed by a renderer. */
  initializationState?: 'pending' | 'stopped'
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  /** From `remoteTabFaviconUrl`; null clears it. Old hosts omit it, so clients keep what they have. */
  faviconUrl?: string | null
  loadError?: BrowserLoadError | null
  certificateFailure?: BrowserCertificateFailure | null
  /** The page is playing sound; absent when silent and from older hosts. */
  audible?: true
  /** The host muted the tab's sound; absent when unmuted and from older hosts. */
  audioMuted?: true
  /** An agent is using the page; absent otherwise and from older hosts. */
  agentDriving?: true
  agentDrivingActivityId?: string
  color?: string | null
  isPinned?: boolean
  isActive: boolean
  /** The paired server the page runs on. Its publisher sets it; runtimes strip it before serving. */
  hostRuntimeEnvironmentId?: string
}

export type RuntimeMobileSessionAgentTab = MobileTabReferenceFields & {
  type: 'agent-session'
  id: string
  title: string
  sessionId: string
  replacesSessionId?: string
  /** Host-registered agent; gate names beyond Claude/Codex on client registered-agents capability. */
  agent: StructuredAgentId
  /** The chat is a fork, so its title follows the fork mark. Old hosts omit it. */
  forked?: true
  /** The host appended this chat with no anchor and no client has placed it yet. A chat-scoped
   *  client, whose order omits its other tabs, appends it to the group's end. Old hosts omit it. */
  appendToGroup?: true
  /** The host's structured status row for this chat. Optional: old hosts never send it. */
  chatStatus?: RuntimeMobileSessionAgentTabStatus
  /** The desktop Agents list says this tab's agent has an unread turn. Phones only; hosts with no verdict omit it. */
  unread?: true
  /** Turn timestamp the unread mark covers, so a late read ack cannot clear a newer turn. */
  unreadAt?: number
  color?: string | null
  isPinned?: boolean
  isActive: boolean
}

export type RuntimeMobileSessionAgentTabStatus = Pick<
  AgentStatusEntry,
  | 'state'
  | 'workingMode'
  | 'interrupted'
  | 'mainAgent'
  | 'updatedAt'
  | 'evidenceObservedAt'
  | 'structuredHostOwned'
>

export type RuntimeMobileSessionSnapshotTab =
  | RuntimeMobileSessionTerminalTab
  | RuntimeMobileSessionMarkdownTab
  | RuntimeMobileSessionFileTab
  | RuntimeMobileSessionBrowserTab
  | RuntimeMobileSessionAgentTab

export type RuntimeMobileSessionTerminalClientTab =
  | (RuntimeMobileSessionTerminalTab & { status: 'pending-handle'; terminal: null })
  | (RuntimeMobileSessionTerminalTab & { status: 'ready'; terminal: string })

export type RuntimeMobileSessionClientTab =
  | RuntimeMobileSessionTerminalClientTab
  | RuntimeMobileSessionMarkdownTab
  | RuntimeMobileSessionFileTab
  | RuntimeMobileSessionBrowserTab
  | RuntimeMobileSessionAgentTab
