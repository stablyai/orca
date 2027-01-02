import type {
  RuntimeMobileSessionTabCloseResult,
  RuntimeMobileSessionTabsResult
} from '../../remote-runtime/session-graph/runtime-session-contracts'
import type { BuiltInWindowsTerminalShell } from '../../shell/launch/windows-terminal-shell'
import type { SessionReadTerminalScrollbackResult } from './session-terminal-scrollback-params'

export type SessionTabsInventory = {
  snapshots: RuntimeMobileSessionTabsResult[]
  authoritative?: true
}

type SessionTabPhonePickResult = {
  tabId: string
  sessionId: string
  title: string
  selectedAt: number
}

export type SessionTabRpcResults = {
  'session.readTerminalScrollback': SessionReadTerminalScrollbackResult
  'session.tabs.activate': RuntimeMobileSessionTabsResult
  'session.tabs.close': RuntimeMobileSessionTabCloseResult
  'session.tabs.list': RuntimeMobileSessionTabsResult
  'session.tabs.listAll': SessionTabsInventory
  'session.tabs.phonePick': SessionTabPhonePickResult | null
  'session.tabs.recordDesktopPick': boolean
  'session.tabs.terminalShellChoices': { shells: BuiltInWindowsTerminalShell[] }
}
