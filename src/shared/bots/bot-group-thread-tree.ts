import {
  botGroupDisplayParent,
  botGroupHandoffOperationId,
  sameBotGroupRoom
} from './bot-group-display-placement'
import {
  botGroupTurnReplyText,
  type BotGroupMessage,
  type BotGroupPostedReply,
  type BotGroupTurn
} from './bot-group-schema'

export const DEFAULT_BOT_GROUP_MAX_VISUAL_DEPTH = 3

type TreePosition = {
  id: string
  depth: number
  visualDepth: number
  descendantCount: number
  children: BotGroupThreadNode[]
}

export type BotGroupThreadMessageNode = TreePosition & {
  kind: 'message'
  message: BotGroupMessage
}

export type BotGroupThreadTurnNode = TreePosition & {
  kind: 'turn'
  turn: BotGroupTurn
}

export type BotGroupThreadMissingParentNode = TreePosition & {
  kind: 'missing-parent'
  messageId?: string
  sequence?: number
}

export type BotGroupThreadRoot = BotGroupThreadMessageNode | BotGroupThreadMissingParentNode

export type BotGroupThreadNode = BotGroupThreadRoot | BotGroupThreadTurnNode

function position(id: string): TreePosition {
  return { id, depth: 0, visualDepth: 0, descendantCount: 0, children: [] }
}

function turnNode(turn: BotGroupTurn): BotGroupThreadTurnNode {
  return { ...position(`turn:${turn.operationId}`), kind: 'turn', turn }
}

type ParentLink = NonNullable<ReturnType<typeof botGroupDisplayParent>>

function breakParentCycles(
  parents: Map<string, ParentLink>,
  byId: ReadonlyMap<string, BotGroupMessage>
): void {
  const checked = new Set<string>()
  for (const start of byId.keys()) {
    if (checked.has(start)) {
      continue
    }
    const path = new Map<string, BotGroupMessage>()
    let current = byId.get(start)
    while (current && !checked.has(current.id)) {
      if (path.has(current.id)) {
        let oldest = current
        let inCycle = false
        for (const message of path.values()) {
          inCycle ||= message.id === current.id
          if (inCycle && compareMessages(message, oldest) < 0) {
            oldest = message
          }
        }
        parents.delete(oldest.id)
        break
      }
      path.set(current.id, current)
      const parent = parents.get(current.id)
      current = parent ? byId.get(parent.messageId) : undefined
    }
    for (const id of path.keys()) {
      checked.add(id)
    }
  }
}

function compareMessages(a: BotGroupMessage, b: BotGroupMessage): number {
  return a.sequence - b.sequence || Number(a.id > b.id) - Number(a.id < b.id)
}

function compareReplies(a: BotGroupPostedReply, b: BotGroupPostedReply): number {
  return (
    a.order.after - b.order.after ||
    a.order.reply - b.order.reply ||
    (a.order.tie ?? 0) - (b.order.tie ?? 0)
  )
}

function countDescendants(roots: readonly BotGroupThreadRoot[], maxVisualDepth: number): void {
  const nodes: BotGroupThreadNode[] = [...roots]
  for (const node of nodes) {
    for (const child of node.children) {
      child.depth = node.depth + 1
      child.visualDepth = Math.min(child.depth, maxVisualDepth)
      nodes.push(child)
    }
  }
  for (let index = nodes.length - 1; index >= 0; index--) {
    const node = nodes[index]
    node.descendantCount = node.children.reduce(
      (count, child) => count + 1 + child.descendantCount,
      0
    )
  }
}

export function buildBotGroupThreadForest(
  messages: readonly BotGroupMessage[],
  replies: readonly BotGroupPostedReply[] = [],
  { maxVisualDepth = 3 }: { maxVisualDepth?: number } = {}
): BotGroupThreadRoot[] {
  const ordered = messages.toSorted(compareMessages)
  const byId = new Map(ordered.map((message) => [message.id, message]))
  const byOperation = new Map<string, BotGroupMessage>()
  const replyByOperation = new Map(
    replies.toSorted(compareReplies).map((reply) => [reply.turn.operationId, reply])
  )
  const nodes = new Map<string, BotGroupThreadMessageNode>()
  const turns = new Map<string, BotGroupThreadTurnNode>()
  for (const message of ordered) {
    const node: BotGroupThreadMessageNode = { ...position(message.id), kind: 'message', message }
    nodes.set(message.id, node)
    for (const turn of message.turns) {
      const posted = replyByOperation.get(turn.operationId)?.turn
      const child = turnNode(posted ? withPostedReply(turn, posted) : turn)
      node.children.push(child)
      byOperation.set(turn.operationId, message)
      turns.set(turn.operationId, child)
    }
  }

  const parents = new Map<string, ParentLink>()
  const offPageHandoffs = new Map<string, string>()
  for (const message of ordered) {
    const link = botGroupDisplayParent(message, (id) => byOperation.get(id))
    const operationId = message.displayPlacement
      ? undefined
      : botGroupHandoffOperationId(message.id)
    if (operationId && !byOperation.has(operationId) && replyByOperation.has(operationId)) {
      offPageHandoffs.set(message.id, operationId)
      continue
    }
    const loaded = link && byId.get(link.messageId)
    if (link && (!loaded || sameBotGroupRoom(message, loaded))) {
      parents.set(message.id, link)
    }
  }
  breakParentCycles(parents, byId)

  const missingMessageByOperation = new Map<string, string>()
  for (const parent of parents.values()) {
    if (parent.operationId && !byId.has(parent.messageId)) {
      missingMessageByOperation.set(parent.operationId, parent.messageId)
    }
  }

  const missing = new Map<string, BotGroupThreadMissingParentNode>()
  function placeholder(id: string, messageId?: string, sequence?: number) {
    let node = missing.get(id)
    if (!node) {
      node = { ...position(id), kind: 'missing-parent', messageId, sequence }
      missing.set(id, node)
    } else if (sequence !== undefined) {
      node.sequence = Math.min(node.sequence ?? sequence, sequence)
    }
    return node
  }

  const handoffOperations = new Set(offPageHandoffs.values())
  const visibleSequences = new Set(ordered.map(({ sequence }) => sequence))
  const offPageTurns = new Map<
    string,
    { parent: BotGroupThreadMissingParentNode; node: BotGroupThreadTurnNode }
  >()
  for (const reply of [...replyByOperation.values()].sort(compareReplies)) {
    const { operationId } = reply.turn
    const messageId = missingMessageByOperation.get(operationId)
    if (
      turns.has(operationId) ||
      (!messageId &&
        !handoffOperations.has(operationId) &&
        !visibleSequences.has(reply.order.after))
    ) {
      continue
    }
    const parent = placeholder(
      messageId ?? `reply:${operationId}`,
      messageId,
      messageId ? undefined : reply.order.after
    )
    const node = turnNode(reply.turn)
    parent.children.push(node)
    offPageTurns.set(operationId, { parent, node })
  }

  const roots: BotGroupThreadRoot[] = []
  for (const node of nodes.values()) {
    const operation = offPageHandoffs.get(node.id)
    const handoff = operation ? offPageTurns.get(operation) : undefined
    if (handoff) {
      handoff.node.children.push(node)
      continue
    }
    const link = parents.get(node.id)
    if (!link) {
      roots.push(node)
      continue
    }
    const parent =
      nodes.get(link.messageId) ??
      placeholder(
        link.messageId,
        link.messageId,
        node.message.rootRequestId === link.messageId ? node.message.rootSequence : undefined
      )
    const { operationId } = link
    const loadedTurn =
      operationId && byOperation.get(operationId)?.id === link.messageId
        ? turns.get(operationId)
        : undefined
    const offPage = operationId ? offPageTurns.get(operationId) : undefined
    const target = loadedTurn ?? (offPage?.parent === parent ? offPage.node : parent)
    target.children.push(node)
  }
  roots.unshift(...missing.values())
  roots.sort(
    (a, b) =>
      rootSequence(a) - rootSequence(b) ||
      Number(a.kind === 'missing-parent' && a.messageId === undefined) -
        Number(b.kind === 'missing-parent' && b.messageId === undefined)
  )
  countDescendants(
    roots,
    Number.isFinite(maxVisualDepth) ? Math.max(0, Math.floor(maxVisualDepth)) : 3
  )
  return roots
}

function rootSequence(node: BotGroupThreadRoot): number {
  return node.kind === 'message' ? node.message.sequence : (node.sequence ?? 0)
}

function mergeWorkerDispatchIds(
  primary: readonly string[] | undefined,
  secondary: readonly string[] | undefined
): string[] | undefined {
  if (!primary?.length && !secondary?.length) {
    return undefined
  }
  const merged = new Set<string>(primary ?? [])
  for (const id of secondary ?? []) {
    merged.add(id)
  }
  return [...merged]
}

function withPostedReply(turn: BotGroupTurn, posted: BotGroupTurn): BotGroupTurn {
  const workerDispatchIds = mergeWorkerDispatchIds(turn.workerDispatchIds, posted.workerDispatchIds)
  return {
    ...turn,
    reply: posted.reply === undefined ? turn.reply : posted.reply,
    answer: turn.answer ?? posted.answer,
    outcome: turn.outcome ?? posted.outcome,
    durationMs: turn.durationMs ?? posted.durationMs,
    ...(workerDispatchIds ? { workerDispatchIds } : {})
  }
}

export function botGroupThreadTextPreview(raw: string, maxLength = 88): string {
  const collapsed = raw.replaceAll('`', '').replaceAll(/\s+/g, ' ').trim()
  if (collapsed.length <= maxLength) {
    return collapsed
  }
  return `${collapsed.slice(0, Math.max(1, maxLength - 1)).trimEnd()}…`
}

export function botGroupThreadNodePreview(node: BotGroupThreadNode): string {
  if (node.kind === 'turn') {
    return botGroupThreadTextPreview(botGroupTurnReplyText(node.turn.reply, node.turn.answer) ?? '')
  }
  if (node.kind === 'missing-parent') {
    return ''
  }
  const text =
    node.message.text.trim() ||
    (node.message.turns[0]
      ? (botGroupTurnReplyText(node.message.turns[0].reply, node.message.turns[0].answer) ?? '')
      : '')
  return botGroupThreadTextPreview(text)
}

/** Returns ancestor branch IDs from root down to the direct parent of `targetId`, or `null` if absent. */
export function findBotGroupThreadAncestorPath(
  forest: readonly BotGroupThreadRoot[],
  targetId: string
): string[] | null {
  const search = (nodes: readonly BotGroupThreadNode[], path: string[]): string[] | null => {
    for (const node of nodes) {
      if (node.id === targetId || (node.kind === 'turn' && node.turn.operationId === targetId)) {
        return path
      }
      const found = search(node.children, [...path, node.id])
      if (found) {
        return found
      }
    }
    return null
  }
  return search(forest, [])
}

/** Returns ancestor branch IDs from root down to the direct parent of `targetId`. */
export function findBotGroupThreadAncestorIds(
  forest: readonly BotGroupThreadRoot[],
  targetId: string
): string[] {
  return findBotGroupThreadAncestorPath(forest, targetId) ?? []
}
