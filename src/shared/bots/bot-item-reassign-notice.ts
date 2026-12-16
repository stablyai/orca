export type BotItemReportDestination =
  | { kind: 'chat'; chatId: string; title?: string }
  | { kind: 'parent'; dispatchId?: string }
  | { kind: 'terminal'; handle?: string }
  | { kind: 'peer' }
  | { kind: 'unbound' }
  | { kind: 'unknown' }

export type BotItemWorkerNotice = {
  dispatchId: string
  title?: string
  state: 'working' | 'unknown'
  runId?: string
  destination: BotItemReportDestination
}

export type BotItemReassignNotice = {
  summary: string
  workers: BotItemWorkerNotice[]
}
