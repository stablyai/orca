import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { isTerminalLeafId } from '../../workspace-layout/stable-pane-id'
import { isValidHostTerminalTabId } from '../../workspace-layout/terminal-surfaces/terminal-tab-id'
import type { TuiAgent } from '../../agent-launch/catalog/tui-agent'
import { isTuiAgent } from '../../agent-launch/catalog/tui-agent-config'
import { parseExecutionHostId, type ExecutionHostId } from '../../execution-host/execution-host'

const workspace = lazyZodSchema(() => z.string().min(1))

/** An open into a new group, named by the command's groupId, beside this one (NewGroupSplit). */
export const NewGroupSplit = lazyZodSchema(() =>
  z
    .object({
      besideGroupId: z.string().min(1),
      besideLastGroupId: z.string().min(1).optional(),
      direction: z.enum(['left', 'right', 'up', 'down'])
    })
    .optional()
)

const TerminalCreation = lazyZodSchema(() =>
  z.object({
    defaultTitle: z.string().min(1).optional(),
    shellOverride: z.string().min(1).optional(),
    startupCwd: z.string().min(1).optional(),
    forceHostRuntime: z.literal(true).optional(),
    launchAgent: z
      .custom<TuiAgent>((value) => typeof value === 'string' && isTuiAgent(value))
      .optional(),
    executionHostId: z
      .custom<ExecutionHostId>(
        (value) => typeof value === 'string' && parseExecutionHostId(value) !== null
      )
      .optional()
  })
)

/** Preserve window-created tab/pane IDs for immediate callers; refuse collisions and replay creates idempotently. */
export const CreateTerminalTabCommand = lazyZodSchema(() =>
  z.object({
    type: z.literal('createTerminalTab'),
    workspace,
    tabId: z.string().refine(isValidHostTerminalTabId),
    leafId: z.string().refine(isTerminalLeafId),
    groupId: z.string().min(1).optional(),
    afterTabId: z.string().min(1).optional(),
    viewMode: z.enum(['terminal', 'chat']).optional(),
    createdAt: z.number().int().nonnegative().optional(),
    quickCommandLabel: z.string().trim().min(1).optional(),
    creation: TerminalCreation.optional(),
    /** Only into a workspace with no tab in main's copy; otherwise nothing is created. */
    initial: z.literal('activation').optional(),
    split: NewGroupSplit
  })
)

/** Apply ordered defaults under window-proposed IDs only before the workspace is marked; reject collisions. */
export const ApplyDefaultTabsCommand = lazyZodSchema(() =>
  z.object({
    type: z.literal('applyDefaultTabs'),
    workspace,
    tabs: z.array(
      z.object({
        tabId: z.string().refine(isValidHostTerminalTabId),
        leafId: z.string().refine(isTerminalLeafId),
        title: z.string().trim().min(1).optional(),
        color: z.string().min(1).optional(),
        creation: TerminalCreation.optional()
      })
    )
  })
)
