import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { isTuiAgent } from '../../agent-launch/catalog/tui-agent-config'
import { PLUGIN_COMMAND_ALIAS_ACTION_IDS } from '../contributions/plugin-command-actions'
import { parseWorkspaceKey } from '../../workspace/identity/workspace-scope'
import { spec, WORKER_ONLY } from './plugin-host-method-spec'

/**
 * Orca state and actions a full-access worker cannot reach from Node: its workspaces, terminals
 * and agents. Each runs the runtime method the `orca` CLI runs, on the host that owns the
 * workspace (local, WSL or SSH), so a mod acts exactly as `orca terminal create` would.
 */

/** Provisional release floor for host API 1.7, for plugins that require it in `engines.orca`
 *  instead of checking `host.has`; not a stock-release claim. */
export const PLUGIN_HOST_API_1_7_SINCE = '1.4.259'

export const PLUGIN_WORKSPACE_LIST_LIMIT = 500
export const PLUGIN_PROJECT_LIST_LIMIT = 500
export const PLUGIN_TERMINAL_READ_MAX_LINES = 2000
export const PLUGIN_HOST_ID_MAX_LENGTH = 1024
const ID_MAX = PLUGIN_HOST_ID_MAX_LENGTH
export const PLUGIN_HOST_TEXT_MAX_LENGTH = 4096
const TEXT_MAX = PLUGIN_HOST_TEXT_MAX_LENGTH

export const pluginWorkspaceIdSchema = lazyZodSchema(() => z.string().min(1).max(ID_MAX))
export const pluginTerminalIdSchema = lazyZodSchema(() => z.string().min(1).max(ID_MAX))
const workspaceId = pluginWorkspaceIdSchema
const terminalId = pluginTerminalIdSchema

/**
 * The id `workspace.list` gives a workspace: its host-qualified identity when it has one (no path,
 * and it survives the folder moving), else the raw id. Folder workspaces keep their `folder:` key,
 * except on a WSL host: only the identity names that host.
 */
export function pluginWorkspaceId(row: { id: string; identityKey?: string | null }): string {
  return row.identityKey &&
    (parseWorkspaceKey(row.id)?.type !== 'folder' || row.identityKey.startsWith('wt2:runtime%3A'))
    ? `identity:${row.identityKey}`
    : row.id
}

const pluginHostIdSchema = lazyZodSchema(() => z.string().max(ID_MAX).nullable())

const workspaceListParams = lazyZodSchema(() =>
  z
    .strictObject({
      /** Also report each workspace's agent and terminal status. Why opt-in: it refreshes every
       *  terminal host. Hosts before 1.7 refuse it with `invalid_params`. */
      includeStatus: z.boolean().optional()
    })
    .optional()
)
const workspaceStatus = lazyZodSchema(() =>
  z.object({
    /** `working`: an agent works; `permission`: one waits for input; `done`: an agent finished;
     *  `active`: a live terminal and no agent working; `inactive`: no live terminal. */
    state: z.enum(['working', 'permission', 'done', 'active', 'inactive']),
    /** Output arrived since the person last looked, as the sidebar's dot shows. */
    unread: z.boolean(),
    /** Live terminals. */
    terminalCount: z.number().int().nonnegative(),
    /** Milliseconds since the epoch: the last terminal output, else the last activity; null when none. */
    lastActivityAt: z.number().finite().nullable()
  })
)
const workspaceListResult = lazyZodSchema(() =>
  z.object({
    workspaces: z
      .array(
        z.object({
          /** What every other workspace method takes; it names the host too, so a workspace that two
           *  hosts both have is never ambiguous. */
          id: workspaceId,
          /** `folder`: a plain folder, with no Git branch. */
          kind: z.enum(['worktree', 'folder']),
          name: z.string().max(512),
          /** Its project's (repository's) name, or null when it has none, as for project folders.
           *  Absent before host API 1.5. */
          project: z.string().max(512).nullable().optional(),
          /** The project's id, as `project.list` gives it; null for folders of a project group.
           *  Absent before host API 1.7. */
          projectId: z.string().max(ID_MAX).nullable().optional(),
          /** The path on the host that owns it, which may be WSL or an SSH machine. */
          path: z.string().max(ID_MAX),
          branch: z.string().max(512).nullable(),
          /** The host the workspace records: `local`, `ssh:<connection>` or `runtime:<environment>`;
           *  null when it records none (older rows on this machine). A project-group folder gives
           *  its folder's recorded host, null for this machine. From host API 1.11 the list ends
           *  with the workspaces of this computer's running WSL hosts, whose host is
           *  `runtime:<environment>`, whose `path` is a Linux path and which never carry a
           *  `status`. Only `workspace.open` and `editor.open` take their id.
           *  Workspaces on other paired computers are not listed. */
          hostId: pluginHostIdSchema,
          /** Present only with `includeStatus`, for workspaces Orca has a status for. */
          status: workspaceStatus.optional()
        })
      )
      .max(PLUGIN_WORKSPACE_LIST_LIMIT),
    /** More workspaces exist than the list holds, or some were left out for an over-long id or
     *  path. */
    truncated: z.boolean(),
    /** With `includeStatus`: Orca's status listing stopped short, so some rows lack a status they
     *  may have. Absent without `includeStatus` and before host API 1.7. */
    statusTruncated: z.boolean().optional(),
    /** This computer's WSL hosts whose workspaces are missing: `offline` when the host is not
     *  running (it is not asked, so never started), `timeout` when it did not answer in time,
     *  `error` when it refused or answered something unreadable. Absent when none was skipped,
     *  and before host API 1.11. */
    skippedHosts: z
      .array(
        z.object({
          hostId: z.string().max(ID_MAX),
          reason: z.enum(['offline', 'timeout', 'error'])
        })
      )
      .optional()
  })
)

const projectListParams = lazyZodSchema(() => z.strictObject({}).optional())
const projectListResult = lazyZodSchema(() =>
  z.object({
    projects: z
      .array(
        z.object({
          /** What `workspace.list` rows name as `projectId`. */
          id: z.string().min(1).max(ID_MAX),
          name: z.string().max(512),
          /** `folder`: a plain folder, with no Git repository. */
          kind: z.enum(['git', 'folder']),
          /** Always named: `local` for this machine, `ssh:<connection>` or `runtime:<environment>`. */
          hostId: pluginHostIdSchema,
          /** The path on the host that owns it, which may be WSL or an SSH machine. */
          path: z.string().max(ID_MAX),
          /** Hidden from Orca's sidebar on this host (`project.setHidden`); its workspaces still
           *  run. Absent before host API 1.9. */
          hidden: z.boolean().optional(),
          /** Credential-free Git remote identity. Only the canonical host/path key is exposed;
           *  raw remote URLs never cross the plugin boundary. Because the key omits a custom port,
           *  preserve this row's `id` and `hostId` when acting on it instead of using the key as a
           *  unique project id. Null means no usable network remote, and absence means Orca has not
           *  resolved it. Since host API 1.12. */
          gitRemoteIdentity: z
            .object({ canonicalKey: z.string().min(1).max(ID_MAX) })
            .nullable()
            .optional()
        })
      )
      .max(PLUGIN_PROJECT_LIST_LIMIT),
    /** More projects exist than the list holds, or some were left out for an over-long id or path. */
    truncated: z.boolean(),
    /** Paired Orca servers and WSL hosts whose projects are missing. Absent when every host
     *  answered and before host API 1.12. */
    skippedHosts: z
      .array(
        z.object({
          hostId: z.string().max(ID_MAX),
          reason: z.enum(['offline', 'timeout', 'error'])
        })
      )
      .max(PLUGIN_PROJECT_LIST_LIMIT)
      .optional()
  })
)

const workspaceOpenParams = lazyZodSchema(() => z.strictObject({ workspaceId }))
const workspaceOpenResult = lazyZodSchema(() => z.object({ opened: z.literal(true) }))

export const PLUGIN_WORKSPACE_NAME_MAX = 200
// Characters that are invisible or reorder text: controls, bidi controls, zero-width and
// filler characters, variation selectors, tags and interlinear annotation marks.
const HIDDEN_OR_CONTROL_RANGES: readonly (readonly [number, number])[] = [
  [0x00, 0x1f],
  [0x7f, 0x9f],
  [0xad, 0xad],
  [0x34f, 0x34f],
  [0x61c, 0x61c],
  [0x115f, 0x1160],
  [0x17b4, 0x17b5],
  [0x180b, 0x180f],
  [0x200b, 0x200f],
  [0x2028, 0x202e],
  [0x2060, 0x206f],
  [0x2800, 0x2800],
  [0x3164, 0x3164],
  [0xfe00, 0xfe0f],
  [0xfeff, 0xfeff],
  [0xffa0, 0xffa0],
  [0xfff0, 0xfffb],
  [0x1d173, 0x1d17a],
  [0xe0000, 0xe0fff]
]
const isHiddenOrControl = (char: string): boolean => {
  const code = char.codePointAt(0) ?? 0
  return HIDDEN_OR_CONTROL_RANGES.some(([low, high]) => code >= low && code <= high)
}
/** One line of plain text: no control, bidi or invisible characters. */
export function isPluginPlainLine(text: string): boolean {
  return ![...text].some(isHiddenOrControl)
}
/** A name Orca shows as a label: it could otherwise read as another item's name. */
export const pluginLabelNameSchema = lazyZodSchema(() =>
  z
    .string()
    .max(PLUGIN_WORKSPACE_NAME_MAX)
    .refine((name) => name.trim().length > 0, 'name must not be blank')
    .refine(isPluginPlainLine, 'name must be one line of plain text')
)
const workspaceRenameParams = lazyZodSchema(() =>
  z.strictObject({
    workspaceId,
    /** The name the sidebar shows. It replaces an automatic (branch) name or a person's rename. */
    name: pluginLabelNameSchema
  })
)
const workspaceRenameResult = lazyZodSchema(() => z.object({ name: z.string() }))

const terminalCreateParams = lazyZodSchema(() =>
  z.strictObject({
    workspaceId,
    title: z.string().min(1).max(512).optional(),
    /** Run in the new terminal's shell once it starts. */
    command: z.string().min(1).max(TEXT_MAX).optional()
  })
)
const terminalCreateResult = lazyZodSchema(() => z.object({ terminalId }))

const terminalReadParams = lazyZodSchema(() =>
  z.strictObject({
    terminalId,
    /** The newest lines to return; default 200. */
    maxLines: z.number().int().min(1).max(PLUGIN_TERMINAL_READ_MAX_LINES).optional()
  })
)
const terminalReadResult = lazyZodSchema(() =>
  z.object({
    /** Plain text, oldest first, without escape sequences. */
    lines: z.array(z.string()).max(PLUGIN_TERMINAL_READ_MAX_LINES),
    /** Older output exists beyond `lines`. */
    truncated: z.boolean()
  })
)

/** An agent Orca knows: `claude`, `codex`, `antigravity`, ... */
export const pluginAgentSchema = lazyZodSchema(() =>
  z.string().min(1).max(64).refine(isTuiAgent, 'unknown agent')
)

const agentLaunchParams = lazyZodSchema(() =>
  z.strictObject({
    workspaceId,
    agent: pluginAgentSchema,
    /** Sent to the agent as its first message. */
    prompt: z.string().min(1).max(TEXT_MAX).optional()
  })
)
const agentLaunchResult = lazyZodSchema(() =>
  z.object({
    /** The agent's terminal, as `terminal.read` and `terminal.sendText` take it. */
    terminalId
  })
)

/** A `/`-separated path inside the workspace: not absolute, no `..`, no drive letter. */
export function isPluginWorkspaceRelativePath(path: string): boolean {
  const segments = path.split(/[\\/]/)
  return (
    !/^[a-z]:/i.test(path) &&
    segments[0] !== '' &&
    segments.every((segment) => segment !== '..') &&
    segments.some((segment) => segment !== '' && segment !== '.')
  )
}

const editorOpenParams = lazyZodSchema(() =>
  z.strictObject({
    workspaceId,
    /** Relative to the workspace, `/`-separated; it must stay inside it. */
    path: z
      .string()
      .min(1)
      .max(ID_MAX)
      .refine(isPluginWorkspaceRelativePath, 'path must be relative and inside the workspace')
  })
)
const editorOpenResult = lazyZodSchema(() => z.object({ opened: z.literal(true) }))

const commandsRunParams = lazyZodSchema(() =>
  z.strictObject({
    /** A built-in action, the same list `contributes.commands[].action` takes. */
    action: z.enum(PLUGIN_COMMAND_ALIAS_ACTION_IDS)
  })
)
const commandsRunResult = lazyZodSchema(() => z.object({ ran: z.literal(true) }))

export const PLUGIN_WORKSPACE_ACTIONS_API = {
  'workspace.list': spec({
    summary:
      "Lists every workspace, Git worktrees and folders, on this machine and its SSH hosts, then (host API 1.11) those of this computer's running WSL hosts; `skippedHosts` names the WSL hosts that are not running or did not answer. Listing never starts a WSL host. Workspaces on other paired computers are not listed. `includeStatus` (host API 1.7) adds each one's agent status, except on WSL hosts. `hostId` is the host a row records (`local`, `ssh:…`, `runtime:…`), or null when it records none, as for a project-group folder on this machine.",
    since: 3,
    extendedSince: { skippedHosts: 11 },
    scope: 'any-workspace',
    capability: 'workspace:read',
    mutation: false,
    surfaces: WORKER_ONLY,
    params: workspaceListParams,
    result: workspaceListResult
  }),
  'project.list': spec({
    summary:
      "Lists your projects (repositories and folders) on this Orca and, from host API 1.12, every reachable paired Orca server or WSL host; `skippedHosts` reports partial results. `gitRemoteIdentity.canonicalKey` identifies a Git remote without exposing its URL or credentials, but can collide when servers differ only by port, so callers must preserve the selected row's `id` and `hostId`. `id` is what `workspace.list` rows name as `projectId`, and `hostId` is `local`, `ssh:…` or `runtime:…`.",
    since: 7,
    extendedSince: { gitRemoteIdentity: 12, skippedHosts: 12 },
    scope: 'any-workspace',
    capability: 'workspace:read',
    mutation: false,
    surfaces: WORKER_ONLY,
    params: projectListParams,
    result: projectListResult
  }),
  'workspace.open': spec({
    summary:
      'Shows a workspace in Orca, as clicking it in the sidebar does; a folder workspace, or (host API 1.11) one on a WSL host, needs the desktop app. One on a WSL host opens only while that host is running. An id that workspaces on two hosts share (a `folder:` id names no host) is refused.',
    since: 3,
    extendedSince: { workspaceId: 11 },
    scope: 'any-workspace',
    capability: 'workspace:write',
    mutation: true,
    surfaces: WORKER_ONLY,
    params: workspaceOpenParams,
    result: workspaceOpenResult
  }),
  'workspace.rename': spec({
    summary:
      "Renames a workspace in Orca's sidebar, as renaming it by hand does; the name stays until it is renamed again.",
    since: 5,
    scope: 'any-workspace',
    capability: 'workspace:write',
    mutation: true,
    surfaces: WORKER_ONLY,
    params: workspaceRenameParams,
    result: workspaceRenameResult
  }),
  'terminal.create': spec({
    summary: 'Opens a terminal in a workspace, optionally running a command, in the background.',
    since: 3,
    scope: 'any-workspace',
    capability: 'terminal:send',
    mutation: true,
    surfaces: WORKER_ONLY,
    params: terminalCreateParams,
    result: terminalCreateResult
  }),
  'terminal.read': spec({
    summary: `Reads a terminal's newest output as plain text, at most ${PLUGIN_TERMINAL_READ_MAX_LINES} lines.`,
    since: 3,
    scope: 'explicit-terminal',
    capability: 'terminal:read',
    mutation: false,
    surfaces: WORKER_ONLY,
    params: terminalReadParams,
    result: terminalReadResult
  }),
  'agent.launch': spec({
    summary:
      "Starts an agent's CLI in a new terminal of a workspace, in the background, and returns as soon as it starts; a `prompt` is sent once the agent is ready.",
    since: 3,
    scope: 'any-workspace',
    capability: 'agent:launch',
    mutation: true,
    surfaces: WORKER_ONLY,
    params: agentLaunchParams,
    result: agentLaunchResult
  }),
  'editor.open': spec({
    summary:
      "Opens a file of a workspace in an editor tab of Orca's window; desktop app only. `workspace.open` shows the workspace. A file on a WSL host opens only while that host is running.",
    since: 3,
    scope: 'any-workspace',
    capability: 'workspace:write',
    mutation: true,
    surfaces: WORKER_ONLY,
    params: editorOpenParams,
    result: editorOpenResult
  }),
  'commands.run': spec({
    summary:
      "Runs one of Orca's built-in actions in its window, never a plugin's replacement of it; desktop app only.",
    since: 3,
    scope: 'desktop',
    capability: 'workspace:write',
    mutation: true,
    surfaces: WORKER_ONLY,
    params: commandsRunParams,
    result: commandsRunResult
  })
}
