import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { TERMINAL_INPUT_MAX_BYTES } from '../../terminal/input/terminal-input'
import { AGENT_TURN_OUTCOMES } from '../../agent-status/lifecycle/agent-turn-outcome'
import type { PluginHookName } from '../contributions/plugin-hook-contribution'
import { PLUGIN_TERMINAL_ID_MAX_LENGTH } from '../workers/plugin-host-api'

/** How long Orca waits on one plugin's hook before it carries on as if the plugin passed. */
export const PLUGIN_HOOK_DEFAULT_DEADLINE_MS = 2_000

const denyResultSchema = lazyZodSchema(() =>
  z.strictObject({
    /** Why Orca refused; shown to whoever asked for the action. */
    deny: z.string().min(1).max(500)
  })
)

type PluginHookSpec = {
  payload: z.ZodObject
  /** What a handler may return to stop the chain; null when the hook only observes. */
  result: z.ZodType | null
  /** Payload fields `next(event)` may change; any other change is ignored. */
  mutable: readonly string[]
  deadlineMs: number
  summary: string
}

export const terminalSendHookPayloadSchema = lazyZodSchema(() =>
  z.object({
    /** As `workspace.readContext` and `terminal.sendText` name it. */
    terminalId: z.string().min(1).max(PLUGIN_TERMINAL_ID_MAX_LENGTH),
    text: z.string().max(TERMINAL_INPUT_MAX_BYTES),
    /** Whether Enter follows the text. */
    enter: z.boolean(),
    /** `driving`: the CLI or a plugin sending on someone's behalf; `orchestration`: Orca's own
     *  dispatches and relayed messages; `launch`: startup commands and drafts. */
    inputKind: z.enum(['driving', 'orchestration', 'launch'])
  })
)

export const workspaceCreateBeforeHookPayloadSchema = lazyZodSchema(() =>
  z.object({
    kind: z.enum(['worktree', 'folder']),
    /** The project the workspace is created in. */
    projectId: z.string().min(1).max(2048),
    name: z.string().min(1).max(1024),
    /** Branch to create or open; absent when Orca derives it from `name`. Worktrees only. */
    branch: z.string().min(1).max(1024).optional(),
    /** Ref the new branch starts from; absent for the project's default. Worktrees only. */
    base: z.string().min(1).max(1024).optional()
  })
)

export const workspaceCreateAfterHookPayloadSchema = lazyZodSchema(() =>
  z.object({
    workspaceId: z.string().min(1).max(2048),
    kind: z.enum(['worktree', 'folder']),
    path: z
      .string()
      .min(1)
      .max(32 * 1024),
    /** Empty for folder workspaces. */
    branch: z.string().max(1024)
  })
)

/** Variables a hook may add or override; Orca's own (`ORCA_*`) stay Orca's. */
export const pluginHookEnvSchema = lazyZodSchema(() =>
  z
    .record(
      z
        .string()
        .regex(/^[A-Za-z_][A-Za-z0-9_]*$/)
        .max(256)
        .refine((key) => !key.toUpperCase().startsWith('ORCA_'), 'ORCA_* variables are reserved'),
      z.string().max(32 * 1024)
    )
    .refine((env) => Object.keys(env).length <= 64, 'at most 64 variables')
)

const workspaceKindSchema = lazyZodSchema(() => z.enum(['worktree', 'folder']))

export const agentLaunchBeforeHookPayloadSchema = lazyZodSchema(() =>
  z.object({
    /** The agent CLI, e.g. `claude` or `codex`. */
    agent: z.string().min(1).max(64),
    /** Null for a terminal outside any workspace. */
    workspaceId: z.string().min(1).max(2048).nullable(),
    workspaceKind: workspaceKindSchema.nullable(),
    /** As `terminal.sendText` names it, when Orca has one before the process starts. */
    terminalId: z.string().min(1).max(PLUGIN_TERMINAL_ID_MAX_LENGTH).optional(),
    /** The command line Orca runs in the terminal's shell; a prompt given at launch is part of it. */
    command: z.string().min(1).max(TERMINAL_INPUT_MAX_BYTES),
    /** Starts empty: variables to add or override. Orca never shows the agent's environment. */
    env: pluginHookEnvSchema
  })
)

export const agentPromptBeforeHookPayloadSchema = lazyZodSchema(() =>
  z.object({
    /** The agent running in the terminal, when Orca knows it. */
    agent: z.string().min(1).max(64).nullable(),
    terminalId: z.string().min(1).max(PLUGIN_TERMINAL_ID_MAX_LENGTH),
    prompt: z.string().max(TERMINAL_INPUT_MAX_BYTES),
    /** `launch`: the prompt an agent starts with; `driving`/`orchestration` as for `terminal.send`. */
    inputKind: z.enum(['driving', 'orchestration', 'launch'])
  })
)

const createAgentToolCall = () => ({
  /** The agent CLI whose hook reported the call, e.g. `claude` or `codex`. */
  agent: z.string().min(1).max(64),
  workspaceId: z.string().min(1).max(2048).nullable(),
  terminalId: z.string().min(1).max(PLUGIN_TERMINAL_ID_MAX_LENGTH).optional(),
  /** The tool's name as the agent reports it, e.g. `Bash` or `Write`. */
  tool: z.string().min(1).max(256),
  /** The tool's arguments as the agent reports them. */
  input: z.unknown(),
  /** The agent's id for this call, when it reports one. */
  callId: z.string().min(1).max(256).optional()
})

export const agentToolBeforeHookPayloadSchema = lazyZodSchema(() => z.object(createAgentToolCall()))

export const agentToolAfterHookPayloadSchema = lazyZodSchema(() =>
  z.object({
    ...createAgentToolCall(),
    /** The tool's result as the agent reports it, when it does. */
    output: z.unknown().optional()
  })
)

export const agentTurnAfterHookPayloadSchema = lazyZodSchema(() =>
  z.object({
    /** The agent CLI whose hook reported the turn, e.g. `claude` or `codex`. */
    agent: z.string().min(1).max(64),
    workspaceId: z.string().min(1).max(2048).nullable(),
    paneKey: z.string().min(1).max(2048),
    /** The pane's terminal, as `agent.tool.after` names it; absent when Orca cannot tie the pane to one. */
    terminalId: z.string().min(1).max(PLUGIN_TERMINAL_ID_MAX_LENGTH).optional(),
    /** The agent's own session id; absent when Orca has none. */
    sessionId: z.string().min(1).max(256).optional(),
    /** The turn's prompt, cut to 4096 characters; absent when Orca never saw it. */
    prompt: z.string().max(4096).optional(),
    /** The verdict on the turn, the provider's or else the host-observed end. */
    outcome: z.enum(AGENT_TURN_OUTCOMES).optional(),
    /** Epoch ms stamped by the host the agent runs on. */
    startedAt: z.number().finite().optional(),
    endedAt: z.number().finite().optional(),
    /** The provider model for the session, when the status row has it. */
    model: z.string().min(1).max(256).optional()
  })
)

export const editorSaveBeforeHookPayloadSchema = lazyZodSchema(() =>
  z.object({
    /** The editor tab's workspace; null for a file outside any workspace. */
    workspaceId: z.string().min(1).max(2048).nullable(),
    /** Relative to the workspace root (or the absolute path outside one). */
    path: z
      .string()
      .min(1)
      .max(32 * 1024),
    /** The editor's language, e.g. `typescript`, when it has one. */
    languageId: z.string().min(1).max(128).optional(),
    text: z.string().max(TERMINAL_INPUT_MAX_BYTES)
  })
)

export const PLUGIN_HOOK_SPECS = {
  'terminal.send': {
    payload: terminalSendHookPayloadSchema,
    result: denyResultSchema,
    mutable: ['text', 'enter'],
    deadlineMs: PLUGIN_HOOK_DEFAULT_DEADLINE_MS,
    summary:
      'Text Orca, the CLI or a plugin is about to send to a terminal. A person typing (on the desktop, a phone or a paired client) is never hooked, and prompts Orca submits to an agent take `agent.prompt.before` instead. Writes to one terminal stay in order while a hook decides. Rewrite `text` or `enter` with `next`, or return `{ deny }` to refuse the send.'
  },
  'workspace.create.before': {
    payload: workspaceCreateBeforeHookPayloadSchema,
    result: denyResultSchema,
    mutable: ['name', 'branch', 'base'],
    deadlineMs: PLUGIN_HOOK_DEFAULT_DEADLINE_MS,
    summary:
      'A worktree or folder workspace is about to be created. Change `name`, `branch` or `base` with `next`, or return `{ deny }` to refuse it.'
  },
  'workspace.create.after': {
    payload: workspaceCreateAfterHookPayloadSchema,
    result: null,
    mutable: [],
    deadlineMs: PLUGIN_HOOK_DEFAULT_DEADLINE_MS,
    summary:
      'A worktree or folder workspace was created. Observe only: Orca does not wait for it, and results are ignored.'
  },
  'agent.launch.before': {
    payload: agentLaunchBeforeHookPayloadSchema,
    result: denyResultSchema,
    mutable: ['command', 'env'],
    deadlineMs: PLUGIN_HOOK_DEFAULT_DEADLINE_MS,
    summary:
      'Orca is about to start an agent CLI in a terminal, from any launcher (new tab, workspace create, CLI, automation, orchestration). Change `command` or add `env` with `next`, or return `{ deny }` to refuse the launch. Restores of saved sessions are not hooked.'
  },
  'agent.prompt.before': {
    payload: agentPromptBeforeHookPayloadSchema,
    result: denyResultSchema,
    mutable: ['prompt'],
    deadlineMs: PLUGIN_HOOK_DEFAULT_DEADLINE_MS,
    summary:
      'Orca is about to submit a prompt to an agent in a terminal: a launch prompt, an orchestration dispatch, an issue or task prompt, or a prompt sent with `orca terminal send`. A prompt a person submits is never hooked, and writes to one terminal stay in order while it decides. Rewrite `prompt` with `next`, or return `{ deny }` to refuse it.'
  },
  'agent.tool.before': {
    payload: agentToolBeforeHookPayloadSchema,
    result: denyResultSchema,
    mutable: ['input'],
    deadlineMs: PLUGIN_HOOK_DEFAULT_DEADLINE_MS,
    summary:
      'An agent in an Orca terminal is about to run a tool. Claude Code waits for the answer: return `{ deny }` to refuse the call (the agent sees the reason) or change `input` with `next`; the person is still asked as usual. Other agents only report the call, so their results are ignored. Agents on SSH or WSL hosts are not hooked yet.'
  },
  'agent.tool.after': {
    payload: agentToolAfterHookPayloadSchema,
    result: null,
    mutable: [],
    deadlineMs: PLUGIN_HOOK_DEFAULT_DEADLINE_MS,
    summary:
      'An agent in an Orca terminal finished a tool call (successfully or not). Observe only: Orca does not wait for it.'
  },
  'agent.turn.after': {
    payload: agentTurnAfterHookPayloadSchema,
    result: null,
    mutable: [],
    deadlineMs: PLUGIN_HOOK_DEFAULT_DEADLINE_MS,
    summary:
      'An agent in an Orca terminal finished a turn, once per turn, with the prompt that started it and how it ended. Observe only: Orca does not wait for it. Replayed and restored statuses are not reported. Agents on SSH or WSL hosts are not hooked yet.'
  },
  'editor.save.before': {
    payload: editorSaveBeforeHookPayloadSchema,
    result: denyResultSchema,
    mutable: ['text'],
    deadlineMs: PLUGIN_HOOK_DEFAULT_DEADLINE_MS,
    summary:
      'The person is about to save a text file from an Orca editor tab (an explicit save, not autosave). Change `text` with `next` (format on save) or return `{ deny }` to refuse the save, which shows your reason. Edits made while the hook ran stay unsaved.'
  }
} satisfies Record<PluginHookName, PluginHookSpec>

export type PluginHookPayload<H extends PluginHookName> = z.infer<
  (typeof PLUGIN_HOOK_SPECS)[H]['payload']
>

export type PluginHookDenyResult = z.infer<typeof denyResultSchema>
