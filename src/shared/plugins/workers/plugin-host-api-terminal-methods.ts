import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import {
  pluginTerminalIdSchema,
  pluginWorkspaceIdSchema
} from './plugin-host-api-workspace-methods'
import {
  PLUGIN_WORKSPACE_LABEL_MAX_LENGTH,
  PLUGIN_WORKSPACE_TERMINAL_LIMIT
} from './plugin-host-api-workspace-context'
import { spec, WORKER_ONLY } from './plugin-host-method-spec'

/** Terminals of any workspace, by the ids `terminal.read` and `terminal.sendText` take. Each runs
 *  the runtime method `orca terminal list|focus|close` runs, on the host that owns the terminal. */

const terminalListParams = lazyZodSchema(() =>
  z.strictObject({ workspaceId: pluginWorkspaceIdSchema })
)
const terminalListResult = lazyZodSchema(() =>
  z.object({
    terminals: z
      .array(
        z.object({
          id: pluginTerminalIdSchema,
          /** The pane's name, or its terminal title; absent when it has neither. */
          title: z.string().max(PLUGIN_WORKSPACE_LABEL_MAX_LENGTH).optional()
        })
      )
      .max(PLUGIN_WORKSPACE_TERMINAL_LIMIT),
    /** The workspace has more terminals than the list holds. */
    truncated: z.boolean()
  })
)

const terminalTargetParams = lazyZodSchema(() =>
  z.strictObject({ terminalId: pluginTerminalIdSchema })
)
const terminalFocusResult = lazyZodSchema(() =>
  z.object({
    /** False when Orca's window did not move to the terminal: a newer focus request won, or the
     *  window could not show it. */
    focused: z.boolean()
  })
)
const terminalCloseResult = lazyZodSchema(() => z.object({ closed: z.literal(true) }))

const terminalJumpTargetId = lazyZodSchema(() => z.uuid())
export const terminalJumpList = lazyZodSchema(() => {
  const label = z.string().max(PLUGIN_WORKSPACE_LABEL_MAX_LENGTH)
  return z.object({
    targets: z
      .array(
        z.object({
          targetId: terminalJumpTargetId,
          title: label,
          workspace: label,
          hostId: label
        })
      )
      .max(PLUGIN_WORKSPACE_TERMINAL_LIMIT),
    truncated: z.boolean()
  })
})
export type TerminalJumpList = z.infer<typeof terminalJumpList>

export const PLUGIN_TERMINAL_ACTIONS_API = {
  'terminal.listJumpTargets': spec({
    summary: `Lists up to ${PLUGIN_WORKSPACE_TERMINAL_LIMIT} live terminal tabs across this desktop's windows, including paired hosts. Use the opaque targetId only with terminal.jump and refresh the list when a target expires.`,
    since: 11,
    scope: 'desktop',
    capability: 'workspace:read',
    mutation: false,
    surfaces: WORKER_ONLY,
    params: lazyZodSchema(() => z.strictObject({})),
    result: terminalJumpList
  }),
  'terminal.jump': spec({
    summary:
      'Selects a listed tab and its active split in the owning desktop window. False means the target is stale, unavailable or superseded. Acceptance does not confirm keyboard focus.',
    since: 11,
    scope: 'desktop',
    capability: 'workspace:write',
    mutation: true,
    surfaces: WORKER_ONLY,
    params: lazyZodSchema(() => z.strictObject({ targetId: terminalJumpTargetId })),
    result: lazyZodSchema(() => z.object({ accepted: z.boolean() }))
  }),
  'terminal.list': spec({
    summary: `Lists a workspace's terminals, at most ${PLUGIN_WORKSPACE_TERMINAL_LIMIT}; \`workspace.readContext\` lists the focused one's.`,
    since: 7,
    scope: 'any-workspace',
    capability: 'workspace:read',
    mutation: false,
    surfaces: WORKER_ONLY,
    params: terminalListParams,
    result: terminalListResult
  }),
  'terminal.focus': spec({
    summary:
      "Shows any terminal's workspace and focuses its pane, as clicking it does; desktop app only. `focused` is false when a newer focus request won or the window did not move to it.",
    since: 7,
    scope: 'explicit-terminal',
    capability: 'workspace:write',
    mutation: true,
    surfaces: WORKER_ONLY,
    params: terminalTargetParams,
    result: terminalFocusResult
  }),
  'terminal.close': spec({
    summary:
      'Closes a terminal of the focused workspace, or one this plugin opened (`terminal.create`, `agent.launch`), stopping what runs in it (local or SSH); closing its last pane closes the tab. Any other terminal is refused with `action_failed`. A plugin keeps its terminals until it is disabled or removed.',
    since: 7,
    scope: 'explicit-terminal',
    capability: 'terminal:send',
    mutation: true,
    surfaces: WORKER_ONLY,
    params: terminalTargetParams,
    result: terminalCloseResult
  })
}
