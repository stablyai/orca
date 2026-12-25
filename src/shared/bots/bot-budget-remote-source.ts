const PREFIX = 'remote-task:'
const CONVERSATION_PREFIX = `${PREFIX}v2:`

export type BotBudgetRemoteSource = {
  conversationId: string
  taskId: string
  requestKey: string
}

export function botBudgetRemoteSourceId(source: BotBudgetRemoteSource): string {
  return `${CONVERSATION_PREFIX}${[source.conversationId, source.taskId, source.requestKey].map(encodeURIComponent).join(':')}`
}

export function readBotBudgetRemoteSource(sourceId: string): BotBudgetRemoteSource | null {
  if (!sourceId.startsWith(CONVERSATION_PREFIX)) {
    return null
  }
  const fields = sourceId.slice(CONVERSATION_PREFIX.length).split(':')
  if (fields.length !== 3) {
    return null
  }
  try {
    const [conversationId, taskId, requestKey] = fields.map(decodeURIComponent)
    if (!conversationId || !taskId || !requestKey) {
      return null
    }
    const source = { conversationId, taskId, requestKey }
    return botBudgetRemoteSourceId(source) === sourceId ? source : null
  } catch {
    return null
  }
}
