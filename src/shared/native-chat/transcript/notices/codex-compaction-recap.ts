import type { NativeChatMessage } from '../../native-chat-types'
import { BoundedMap } from '../../../collections/bounded-map'

export type CodexRecapSource = {
  scope: string
  messageId: string | null
  request: (itemId: string, locale: string) => Promise<{ text: string }>
}

type RecapState = { status: 'loading' | 'failed' } | { status: 'ready'; text: string }
const results = new BoundedMap<string, RecapState>({ maxEntries: 32 })
const listeners = new Set<() => void>()

export function subscribeToCodexRecaps(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function readCodexRecap(source: CodexRecapSource | null | undefined, itemId?: string) {
  return source && itemId ? results.peek(JSON.stringify([source.scope, itemId])) : undefined
}

// Keep an in-flight request and its answer across disclosure and virtualized row unmounts.
export async function requestCodexRecap(source: CodexRecapSource, itemId: string, locale: string) {
  const key = JSON.stringify([source.scope, itemId])
  const previous = results.peek(key)
  if (itemId !== source.messageId || (previous && previous.status !== 'failed')) {
    return
  }
  const loading = { status: 'loading' } as const
  results.set(key, loading)
  listeners.forEach((listener) => listener())
  const reply = await source.request(itemId, locale).catch(() => null)
  if (results.peek(key) === loading) {
    results.set(
      key,
      typeof reply?.text === 'string' && reply.text.trim()
        ? { status: 'ready', text: reply.text }
        : { status: 'failed' }
    )
    listeners.forEach((listener) => listener())
  }
}

export const CODEX_RECAP_TAIL_LIMIT = 200

// A question goes to the current conversation. Earlier contexts cannot answer it.
export function latestCodexCompactionId(messages: readonly NativeChatMessage[]): string | null {
  for (
    let i = messages.length - 1;
    i >= Math.max(0, messages.length - CODEX_RECAP_TAIL_LIMIT);
    i--
  ) {
    const message = messages[i]
    if (message.role !== 'system' || message.agentId) {
      continue
    }
    for (const block of message.blocks) {
      if (block.type !== 'text' || !block.presentation) {
        continue
      }
      switch (block.presentation) {
        case 'context-cleared':
        case 'harness-switched':
        case 'forked-from':
          return null
        case 'compaction':
          return block.compaction && 'summary' in block.compaction && block.compaction.summary
            ? null
            : message.id
      }
    }
  }
  return null
}

export function codexCompactionRecapPrompt(locale: string): string {
  return locale.split('-')[0] === 'fr'
    ? 'Après la dernière compaction, que retiens-tu de notre travail ? Réponds brièvement à partir de ton contexte actuel, sans outils ni action. Indique l’objectif, les décisions, les contraintes et ce qui reste à faire. Signale tes incertitudes et présente ta réponse comme une reconstitution.'
    : 'What do you remember about our work after the last compaction? Give a brief reconstruction from your current context, in the language of our conversation. Include the goal, decisions, constraints, remaining work and uncertainties. Do not use tools or take any action.'
}
