export type TerminalWindowRenameResult = {
  applied: boolean
  title: string | null
}

export type TerminalRenameRequest = {
  requestId?: string
  tabId: string
  title: string | null
  recordInteraction?: false
}

export type TerminalRenameReply = TerminalWindowRenameResult & {
  requestId: string
  error?: string
}

export type TerminalPaneTitleRequest = {
  requestId?: string
  tabId: string
  leafId: string
  title: string | null
}

export type TerminalPaneTitleReply = TerminalWindowRenameResult & {
  requestId: string
  error?: string
}

export type TerminalWindowRenameUiApi = {
  onRenameTerminal: (callback: (data: TerminalRenameRequest) => void) => () => void
  replyRenameTerminal?: (reply: TerminalRenameReply) => void
  onSetPaneTitle?: (callback: (data: TerminalPaneTitleRequest) => void) => () => void
  replySetPaneTitle?: (reply: TerminalPaneTitleReply) => void
}
