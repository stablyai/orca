// Every card surface in a chat, built from its replies in order, so each copy of a card (the block
// that made it and every block that later updated it) draws the same latest state.

import { ORCA_UI_FILE_MAX_LENGTH, parseOrcaUiBlock, type OrcaUiIssue } from './orca-ui-block'
import { orcaUiMessageSurfaceId, type OrcaUiMessage } from './orca-ui-catalog'
import { orcaUiBlocksOf } from './orca-ui-fence'
import type { OrcaUiJson } from './orca-ui-data-model'
import type { NativeChatMessage } from '../native-chat-types'
import {
  ORCA_UI_MAX_EXPANDED_COMPONENTS,
  applyOrcaUiMessages,
  orcaUiExpandedSize,
  orcaUiSurfaceIssues,
  orcaUiWithSavedEdits,
  type OrcaUiSavedState,
  type OrcaUiSurface,
  type OrcaUiSurfaces
} from './orca-ui-surface'

export type OrcaUiChatReply = { id: string; text: string; final: boolean }

type ReplyMessage = Pick<NativeChatMessage, 'id' | 'role' | 'blocks' | 'state' | 'agentId'>

// Per message object: a transcript re-renders on every streamed delta, but only the growing
// message is a new object, so the rest are read once.
const replyOf = new WeakMap<ReplyMessage, OrcaUiChatReply | null>()

/** The chat's replies that hold cards, in order. */
export function orcaUiChatReplies(messages: readonly ReplyMessage[]): OrcaUiChatReply[] {
  const replies: OrcaUiChatReply[] = []
  for (const message of messages) {
    let reply = replyOf.get(message)
    if (reply === undefined) {
      // Only the chat's own agent: a subagent's reply can't change the conversation's cards.
      const text =
        message.role === 'assistant' && message.agentId === undefined
          ? message.blocks
              .flatMap((block) => (block.type === 'text' ? [block.text] : []))
              .join('\n\n')
          : ''
      reply = text.includes('orca-ui')
        ? { id: message.id, text, final: message.state !== 'running' }
        : null
      replyOf.set(message, reply)
    }
    if (reply) {
      replies.push(reply)
    }
  }
  return replies
}

/** Whether two reads of the chat found the same card replies, so nothing needs rebuilding. */
export function sameOrcaUiChatReplies(
  a: readonly OrcaUiChatReply[],
  b: readonly OrcaUiChatReply[]
): boolean {
  return a.length === b.length && a.every((reply, index) => reply === b[index])
}

/** Parsed blocks per reply, reused while a reply's text is unchanged (streaming re-reads it all). */
export type OrcaUiChatParseCache = Map<
  string,
  { text: string; final: boolean; files: Map<string, string | null>; blocks: OrcaUiMessage[][] }
>

/** A card file's contents if already read; undefined otherwise. Never starts a read: only a card
 *  on screen does, so a long chat's old files aren't all fetched and held. */
export type OrcaUiFileContents = (file: string) => string | null | undefined

export type OrcaUiChatCards = {
  surfaces: OrcaUiSurfaces
  /** The reply that made each surface: the person's saved edits go when it does. */
  madeIn: ReadonlyMap<string, string>
  /** The reply holding each surface's latest message: edits made on that revision go when it does. */
  lastIn: ReadonlyMap<string, string>
}

export function orcaUiChatSurfaces(
  replies: readonly OrcaUiChatReply[],
  saved: ReadonlyMap<string, OrcaUiSavedState>,
  files: OrcaUiFileContents,
  cache: OrcaUiChatParseCache
): OrcaUiChatCards {
  const surfaces: OrcaUiSurfaces = new Map()
  const madeIn = new Map<string, string>()
  const lastIn = new Map<string, string>()
  const seen = new Set<string>()
  for (const reply of replies) {
    seen.add(reply.id)
    let entry = cache.get(reply.id)
    // Why: undefined means the bounded file cache dropped it, not that it changed; keep what was read.
    const fileChanged = entry?.files
      ? [...entry.files].some(([file, contents]) => {
          const now = files(file)
          return now !== undefined && now !== contents
        })
      : false
    if (!entry || entry.text !== reply.text || entry.final !== reply.final || fileChanged) {
      const previous = entry
      const read = new Map<string, string | null>()
      const blocks = orcaUiBlocksOf(reply.text).flatMap((block) => {
        if (block.kind === 'inline') {
          return [parseOrcaUiBlock(block.source, reply.final || block.closed).messages]
        }
        const contents = files(block.file) ?? previous?.files.get(block.file) ?? null
        read.set(block.file, contents)
        return contents === null
          ? []
          : [parseOrcaUiBlock(contents, true, ORCA_UI_FILE_MAX_LENGTH).messages]
      })
      entry = { text: reply.text, final: reply.final, files: read, blocks }
      cache.set(reply.id, entry)
    }
    for (const messages of entry.blocks) {
      const before = new Map(
        messages.map((message) => {
          const id = orcaUiMessageSurfaceId(message)
          return [id, surfaces.get(id)?.revision ?? 0]
        })
      )
      applyOrcaUiMessages(surfaces, messages)
      for (const [id, revision] of before) {
        if ((surfaces.get(id)?.revision ?? 0) !== revision) {
          lastIn.set(id, reply.id)
        }
      }
      for (const message of messages) {
        if ('createSurface' in message && !madeIn.has(message.createSurface.surfaceId)) {
          madeIn.set(message.createSurface.surfaceId, reply.id)
        }
      }
    }
  }
  for (const id of cache.keys()) {
    if (!seen.has(id)) {
      cache.delete(id)
    }
  }
  if (saved.size > 0) {
    for (const [id, surface] of surfaces) {
      surfaces.set(id, orcaUiWithSavedEdits(surface, saved))
    }
  }
  return { surfaces, madeIn, lastIn }
}

export type OrcaUiBlockView = {
  drawn: OrcaUiSurface[]
  issues: OrcaUiIssue[]
  /** Nothing drawn and nothing wrong: the block deleted its card, or updated one before the loaded history. */
  removed: boolean
  updatedEarlier: boolean
}

/** What one block draws: each surface it touches at the chat's latest state (`chat`), or alone outside a chat. */
export function orcaUiBlockView(
  source: string,
  final: boolean,
  maxLength: number | undefined,
  chat: OrcaUiSurfaces | null
): OrcaUiBlockView {
  const block = parseOrcaUiBlock(source, final, maxLength)
  const alone: OrcaUiSurfaces = new Map()
  const aloneIssues = applyOrcaUiMessages(alone, block.messages)
  const shown = [...new Set(block.messages.map(orcaUiMessageSurfaceId))].map((id) => ({
    id,
    surface: chat?.get(id) ?? alone.get(id)
  }))
  // In a chat, an update to a card made before the loaded history isn't an error: it's just not here.
  const offPage = chat ? shown.filter(({ surface }) => !surface).map(({ id }) => id) : []
  const issues = final
    ? [
        ...block.issues,
        ...aloneIssues.filter(
          (issue) => !chat?.has(issue.surfaceId) && !offPage.includes(issue.surfaceId)
        ),
        ...shown.flatMap(({ surface }) => (surface ? orcaUiSurfaceIssues(surface) : []))
      ]
    : []
  const drawn = shown.flatMap(({ surface }) =>
    surface &&
    !surface.deleted &&
    surface.components.has('root') &&
    orcaUiExpandedSize(surface) <= ORCA_UI_MAX_EXPANDED_COMPONENTS
      ? [surface]
      : []
  )
  const quiet = drawn.length === 0 && issues.length === 0
  return {
    drawn,
    issues,
    removed: quiet && shown.some(({ surface }) => surface?.deleted),
    updatedEarlier: quiet && offPage.length > 0
  }
}

/** The person's saved edits, keyed by surface, as the host returns them. */
export function orcaUiSavedStates(
  rows: readonly { surfaceId: string; base: number; patches: Record<string, unknown> }[]
): Map<string, OrcaUiSavedState> {
  return new Map(
    rows.map((row) => [
      row.surfaceId,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the host returns these rows as parsed JSON, so every value is JSON.
      { base: row.base, patches: row.patches as Record<string, OrcaUiJson> }
    ])
  )
}
