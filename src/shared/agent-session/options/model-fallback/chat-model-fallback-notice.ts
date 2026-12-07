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

/** What the chat shows when it is back on its own model. */
export function modelReturnNotice(
  agent: string,
  fallback: Pick<ChatModelFallback, 'from'>
): string {
  const from = unlistedModelLabel(agent, fallback.from)
  return `An account has room for ${from} again. This chat is back on ${from}.`
}
