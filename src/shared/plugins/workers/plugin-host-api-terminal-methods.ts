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
 *  the runtime method `orca terminal list|focus|close|set-pane-title` runs, on the host that owns
 *  the terminal. */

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
const terminalSetPaneTitleParams = lazyZodSchema(() =>
  z.strictObject({
    terminalId: pluginTerminalIdSchema,
    /** Empty or blank clears the name, so the pane shows its terminal title again. */
    title: z.string().max(PLUGIN_WORKSPACE_LABEL_MAX_LENGTH)
  })
)
const terminalSetPaneTitleResult = lazyZodSchema(() =>
  z.object({
    /** The trimmed name Orca applied (for a window-owned pane, sent to the window); null when cleared. */
    title: z.string().max(PLUGIN_WORKSPACE_LABEL_MAX_LENGTH).nullable()
  })
)

export const PLUGIN_TERMINAL_ACTIONS_API = {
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
  }),
  'terminal.setPaneTitle': spec({
    summary:
      "Names one pane of a terminal tab, as editing the title in its header does; the tab's own name is untouched. `title` is at most 512 characters, counted before it is trimmed; an empty or blank one clears the name; the result is the trimmed name, or null when cleared. A pane that Orca's main process owns is renamed in its layout, on headless serve too, and the result is the name it stored. Other panes need the desktop app: the name is sent to the window, and the result does not confirm the window applied it.",
    since: 11,
    scope: 'explicit-terminal',
    capability: 'workspace:write',
    mutation: true,
    surfaces: WORKER_ONLY,
    params: terminalSetPaneTitleParams,
    result: terminalSetPaneTitleResult
  })
}
