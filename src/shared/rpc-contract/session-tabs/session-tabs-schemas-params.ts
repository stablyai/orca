import { BotLinkOpenTargetSchema } from '../../bots/links/bot-link-open-target'
import { z } from 'zod'
import { lazyZodSchema, unwrapLazyZodSchema } from '../../schema/lazy-zod-schema'
import { SessionTabListPerson } from './session-tab-list-person-params'
import { RUNTIME_NAVIGATION_TARGETS } from '../../remote-runtime/session-graph/runtime-navigation'
import { TAB_ACTIVATION_INTENTS } from '../../workspace-layout/tab-groups/tab-activation-intent'
import { OptionalBoolean } from '../rpc-param-primitives'
import { sleepingAgentLaunchConfigSchema } from '../../workspace-session/workspace-session-sleeping-agents'
import type { TuiAgent } from '../../agent-launch/catalog/tui-agent'
import { isTuiAgent } from '../../agent-launch/catalog/tui-agent-config'
import { SessionTabResumeHint } from './session-tab-resume-hint-params'
import { LEGACY_MAX_QUICK_COMMAND_AGENT_PROMPT_LENGTH } from '../../terminal/quick-commands/terminal-quick-command-prompt-limit'
import {
  ResumeProviderSessionParam,
  WindowsShellOverrideParam
} from '../terminal/terminal-unary-params'

export const WorktreeTabSelector = lazyZodSchema(() =>
  z.object({
    worktree: z
      .unknown()
      .transform((v) => (typeof v === 'string' ? v : ''))
      .pipe(z.string().min(1, 'Missing worktree selector'))
  })
)

export const SessionTabListRead = lazyZodSchema(() =>
  unwrapLazyZodSchema(WorktreeTabSelector).extend({
    person: unwrapLazyZodSchema(SessionTabListPerson).optional()
  })
)

export const SessionTabsUnsubscribe = lazyZodSchema(() =>
  unwrapLazyZodSchema(WorktreeTabSelector).extend({
    subscriptionId: z.string().min(1).optional()
  })
)

const ActivateTab = lazyZodSchema(() =>
  unwrapLazyZodSchema(WorktreeTabSelector).extend({
    tabId: z
      .unknown()
      .transform((v) => (typeof v === 'string' ? v : ''))
      .pipe(z.string().min(1, 'Missing tab id')),
    leafId: z.string().max(128).optional(),
    notifyClients: unwrapLazyZodSchema(OptionalBoolean),
    navigation: z.enum(RUNTIME_NAVIGATION_TARGETS).optional(),
    // Absent means user intent for old clients; only automatic activation may refuse a slept pane.
    intent: z.enum(TAB_ACTIVATION_INTENTS).optional()
  })
)

export const BotLinkActivateTab = lazyZodSchema(() =>
  unwrapLazyZodSchema(ActivateTab).extend({
    botLinkTarget: unwrapLazyZodSchema(BotLinkOpenTargetSchema).optional(),
    person: unwrapLazyZodSchema(SessionTabListPerson).optional(),
    // Sent ungated: older hosts' non-strict schema strips it.
    // A malformed hint is dropped, never the open.
    resumeHint: unwrapLazyZodSchema(SessionTabResumeHint).optional().catch(undefined)
  })
)

export const CloseTab = lazyZodSchema(() =>
  unwrapLazyZodSchema(ActivateTab).extend({
    // Absent preserves legacy user closes; lifecycle intent uses the evidence-bearing method.
    // Send replay only with SESSION_TAB_CLOSE_REPLAY_REASON_RUNTIME_CAPABILITY after reconnect.
    reason: z.enum(['user', 'replay']).optional(),
    // A retry for a retired tab requires an explicit provider shutdown receipt.
    retiredChatSessionId: z.string().min(1).optional(),
    // Confirmed pinned-tab close; gate on SESSION_TAB_CLOSE_FORCE_RUNTIME_CAPABILITY because old hosts strip and refuse.
    force: z.literal(true).optional(),
    // Consents to the pin, never to losing unsaved text. Sent ungated: old hosts strip it and refuse.
    pinConfirmed: z.literal(true).optional(),
    // Closes the tab in the list a viewer watches (another person's); absent, the caller's own.
    person: unwrapLazyZodSchema(SessionTabListPerson).optional(),
    // The terminal handle the client saw; a pane now running another terminal refuses. Gate on
    // SESSION_TABS_CONTINUE_TERMINAL_IN_CHAT_RUNTIME_CAPABILITY because old hosts strip it.
    terminal: z.string().min(1).max(256).optional()
  })
)

export const CloseLifecycleTab = lazyZodSchema(() =>
  unwrapLazyZodSchema(ActivateTab).extend({
    reason: z.enum(['pty-exit', 'cleanup']),
    publicationEpoch: z.string().min(1).max(128),
    terminal: z.string().min(1).max(256)
  })
)

import { TerminalPaneLayoutNodeSchema } from './terminal-pane-layout-node-params'
export { TerminalPaneLayoutNodeSchema } from './terminal-pane-layout-node-params'

export const UpdatePaneLayout = lazyZodSchema(() =>
  unwrapLazyZodSchema(WorktreeTabSelector).extend({
    tabId: z
      .unknown()
      .transform((v) => (typeof v === 'string' ? v : ''))
      .pipe(z.string().min(1, 'Missing tab id')),
    root: z.union([z.null(), unwrapLazyZodSchema(TerminalPaneLayoutNodeSchema)]),
    expandedLeafId: z.string().max(128).nullable().optional(),
    chatLeafId: z.string().max(128).nullable().optional(),
    titlesByLeafId: z.record(z.string(), z.string()).optional(),
    // Only these leaves were renamed; other titles are resends. Older gesture intent is stripped unread.
    renamedLeafIds: z.array(z.string().max(128)).max(64).optional().catch(undefined),
    person: unwrapLazyZodSchema(SessionTabListPerson).optional()
  })
)

const MovePaneId = lazyZodSchema(() =>
  z
    .unknown()
    .transform((v) => (typeof v === 'string' ? v : ''))
    .pipe(z.string().min(1).max(512))
)

export const MovePaneToNewTab = lazyZodSchema(() => {
  const paneId = unwrapLazyZodSchema(MovePaneId)
  return unwrapLazyZodSchema(WorktreeTabSelector).extend({
    sourceTabId: paneId,
    targetTabId: paneId,
    leafId: paneId,
    // Where the client dropped the new tab; without it the host appends the tab.
    targetGroupId: z.string().min(1).max(512).optional(),
    index: z.number().int().min(0).optional(),
    person: unwrapLazyZodSchema(SessionTabListPerson).optional()
  })
})
export const SetTabProps = lazyZodSchema(() =>
  unwrapLazyZodSchema(WorktreeTabSelector).extend({
    tabId: z
      .unknown()
      .transform((v) => (typeof v === 'string' ? v : ''))
      .pipe(z.string().min(1, 'Missing tab id')),
    // undefined = leave unchanged; null = clear color / unset.
    color: z.string().max(64).nullable().optional(),
    isPinned: z.boolean().optional(),
    // undefined = leave unchanged; no "clear" semantic (absence means default 'terminal').
    viewMode: z.enum(['terminal', 'chat']).optional(),
    // A terminal tab's manual name; null clears it. Older hosts strip it and change nothing.
    customTitle: z.string().max(512).nullable().optional(),
    person: unwrapLazyZodSchema(SessionTabListPerson).optional()
  })
)

export const CreateTerminalTab = lazyZodSchema(() =>
  unwrapLazyZodSchema(WorktreeTabSelector)
    .extend({
      person: unwrapLazyZodSchema(SessionTabListPerson).optional(),
      sourceChatFork: z
        .object({ sessionId: z.string().min(1) })
        .strict()
        .optional(),
      afterTabId: z.string().optional(),
      targetGroupId: z.string().optional(),
      command: z.string().optional(),
      // Why: the shell the terminal IS; a shell sent as `command` runs nested in the host default.
      shell: unwrapLazyZodSchema(WindowsShellOverrideParam).optional(),
      cwd: z.string().min(1).optional(),
      env: z.record(z.string(), z.string()).optional(),
      envToDelete: z.array(z.string().min(1).max(256)).max(32).optional(),
      startupCommandDelivery: z.enum(['fast', 'shell-ready']).optional(),
      launchConfig: unwrapLazyZodSchema(sleepingAgentLaunchConfigSchema),
      launchToken: z.string().min(1).max(128).optional(),
      // Record the resumed conversation before hook reports; drop malformed hints, never the create (#10923).
      resumeProviderSession: unwrapLazyZodSchema(ResumeProviderSessionParam)
        .optional()
        .catch(undefined),
      agent: z
        .custom<TuiAgent>(isTuiAgent, {
          message: 'Unknown agent preset'
        })
        .optional(),
      // Legacy phones without agent.launch need host-shell quoting and TUI-ready prompt injection; quick commands retain the legacy cap.
      agentPrompt: z
        .string()
        .max(LEGACY_MAX_QUICK_COMMAND_AGENT_PROMPT_LENGTH)
        .refine((value) => value.trim().length > 0, { message: 'Agent prompt cannot be empty' })
        .optional(),
      trustWorktreeId: z.string().min(1).max(32_768).optional(),
      // agent is the legacy preset; launchAgent preserves launch-plan identity/config across runtime boundaries.
      launchAgent: z
        .custom<TuiAgent>(isTuiAgent, {
          message: 'Unknown launch agent'
        })
        .optional(),
      viewMode: z.enum(['terminal', 'chat']).optional(),
      activate: z.boolean().optional(),
      select: z.boolean().optional(),
      navigation: z.enum(RUNTIME_NAVIGATION_TARGETS).optional(),
      // Retry the same in-flight create on double-tap/reconnect instead of spawning another terminal.
      clientMutationId: z.string().min(1).max(128).optional()
    })
    .superRefine((value, context) => {
      if (value.sourceChatFork) {
        if (!value.clientMutationId) {
          context.addIssue({
            code: 'custom',
            path: ['clientMutationId'],
            message: 'A fork needs a mutation id'
          })
        }
        for (const field of [
          'command',
          'shell',
          'agent',
          'agentPrompt',
          'env',
          'envToDelete',
          'cwd',
          'launchConfig',
          'launchToken',
          'resumeProviderSession',
          'launchAgent',
          'startupCommandDelivery',
          'viewMode'
        ] as const) {
          if (value[field] !== undefined) {
            context.addIssue({
              code: 'custom',
              path: [field],
              message: 'A fork uses host launch settings'
            })
          }
        }
      }
      if (value.agentPrompt !== undefined && value.agent === undefined) {
        context.addIssue({
          code: 'custom',
          path: ['agentPrompt'],
          message: 'Agent prompt requires an agent preset'
        })
      }
      if (value.agentPrompt !== undefined && value.command !== undefined) {
        context.addIssue({
          code: 'custom',
          path: ['agentPrompt'],
          message: 'Agent prompt cannot be combined with a startup command'
        })
      }
      // Why: agent launches plan their own shell, which would silently replace the pick.
      if (value.shell !== undefined && (value.agent || value.launchAgent || value.launchConfig)) {
        context.addIssue({
          code: 'custom',
          path: ['shell'],
          message: 'A shell pick cannot be combined with an agent launch'
        })
      }
    })
)

const requiredString = (message: string) =>
  z
    .unknown()
    .transform((v) => (typeof v === 'string' ? v : ''))
    .pipe(z.string().min(1, message))

export const MoveTab = lazyZodSchema(() => {
  const moveTabBase = {
    worktree: unwrapLazyZodSchema(WorktreeTabSelector).shape.worktree,
    tabId: requiredString('Missing tab id'),
    targetGroupId: requiredString('Missing target group id'),
    person: unwrapLazyZodSchema(SessionTabListPerson).optional()
  }
  return z.discriminatedUnion('kind', [
    z
      .object({
        ...moveTabBase,
        kind: z.literal('reorder'),
        tabOrder: z.array(z.string().min(1)).min(1, 'Missing tab order')
      })
      .strict(),
    z
      .object({
        ...moveTabBase,
        kind: z.literal('move-to-group'),
        index: z.number().int().nonnegative().optional()
      })
      .strict(),
    z
      .object({
        ...moveTabBase,
        kind: z.literal('split'),
        splitDirection: z.enum(['left', 'right', 'up', 'down'])
      })
      .strict()
  ])
})

export const ReadMarkdownTab = lazyZodSchema(() =>
  unwrapLazyZodSchema(ActivateTab).extend({
    person: unwrapLazyZodSchema(SessionTabListPerson).optional()
  })
)

export const SaveMarkdownTab = lazyZodSchema(() =>
  unwrapLazyZodSchema(ActivateTab).extend({
    baseVersion: requiredString('Missing base version'),
    content: z.string(),
    person: unwrapLazyZodSchema(SessionTabListPerson).optional()
  })
)
