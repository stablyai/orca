import { unlistedModelLabel } from '../model-catalog/model-id-label'
import type { ChatModelFallback } from './chat-model-fallback'

/** What the chat shows when Orca moves it off its model at a usage limit. */
export function modelFallbackNotice(
  agent: string,
  fallback: Pick<ChatModelFallback, 'from' | 'to'>
): string {
  const from = unlistedModelLabel(agent, fallback.from)
  const to = unlistedModelLabel(agent, fallback.to)
  return `No saved account has room for ${from}. Continuing on ${to}; this chat returns to ${from} when an account has room.`
}
