import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import type { TabGroupLayoutNode } from '../../workspace-layout/tab-groups/tab-types'
import { OptionalString, requiredString } from '../rpc-param-primitives'
import { TerminalPaneLayoutNodeSchema } from '../session-tabs/terminal-pane-layout-node-params'
import {
  isPtyIncarnationId,
  type PtyIncarnationId
} from '../../terminal/pty/lifecycle/pty-incarnation'

export function parseOrphanGroupLayout(value: unknown): TabGroupLayoutNode | null {
  const stack: { value: unknown; depth: number }[] = [{ value, depth: 0 }]
  let count = 0
  while (stack.length > 0) {
    const current = stack.pop()!
    if (
      current.depth > 64 ||
      ++count > 1_024 ||
      !current.value ||
      typeof current.value !== 'object'
    ) {
      return null
    }
    const node = current.value as Record<string, unknown>
    if (node.type === 'leaf') {
      if (
        typeof node.groupId !== 'string' ||
        node.groupId.length < 1 ||
        node.groupId.length > 256
      ) {
        return null
      }
      continue
    }
    if (
      node.type !== 'split' ||
      (node.direction !== 'horizontal' && node.direction !== 'vertical') ||
      (node.ratio !== undefined &&
        (typeof node.ratio !== 'number' ||
          !Number.isFinite(node.ratio) ||
          node.ratio < 0 ||
          node.ratio > 1))
    ) {
      return null
    }
    stack.push(
      { value: node.first, depth: current.depth + 1 },
      { value: node.second, depth: current.depth + 1 }
    )
  }
  return value as TabGroupLayoutNode
}

export const TerminalOrphanGroupLayout = lazyZodSchema(() =>
  z
    .unknown()
    .transform(parseOrphanGroupLayout)
    .pipe(z.custom<TabGroupLayoutNode>((value) => value !== null, 'Invalid orphan group layout'))
)

export const TerminalOrphanTopology = lazyZodSchema(() =>
  z.object({
    tabs: z
      .array(
        z.object({
          tabId: requiredString('Missing topology tab id').pipe(z.string().max(256)),
          root: TerminalPaneLayoutNodeSchema,
          activeLeafId: requiredString('Missing active leaf id').pipe(z.string().max(128)),
          expandedLeafId: z.string().max(128).nullable()
        })
      )
      .min(1)
      .max(64),
    groups: z
      .array(
        z.object({
          id: z.string().min(1).max(256),
          activeTabId: z.string().min(1).max(256),
          tabOrder: z.array(z.string().min(1).max(256)).min(1).max(64),
          recentTabIds: z.array(z.string().min(1).max(256)).max(64).optional()
        })
      )
      .min(1)
      .max(64),
    groupLayout: TerminalOrphanGroupLayout.optional()
  })
)

export const TerminalOrphanIncarnationId = lazyZodSchema(() =>
  z.custom<PtyIncarnationId>(isPtyIncarnationId, 'Invalid PTY incarnation')
)

export const TerminalAdoptOrphans = lazyZodSchema(() =>
  z.object({
    worktree: requiredString('Missing worktree selector').pipe(z.string().max(32_768)),
    expectedTopologyRevision: z.number().int().nonnegative(),
    claims: z
      .array(
        z.object({
          terminal: requiredString('Missing terminal handle').pipe(z.string().max(256)),
          ptyId: requiredString('Missing PTY id').pipe(z.string().max(8_192)),
          incarnationId: TerminalOrphanIncarnationId,
          tabId: requiredString('Missing tab id').pipe(z.string().max(256)),
          leafId: requiredString('Missing leaf id').pipe(z.string().max(128))
        })
      )
      .min(1)
      .max(64),
    activeTabId: OptionalString.pipe(z.string().max(256).optional()),
    activeGroupId: OptionalString.pipe(z.string().max(256).optional()),
    topology: TerminalOrphanTopology.optional()
  })
)
