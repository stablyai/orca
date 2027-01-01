import {
  isAgentSessionExecutionLocation,
  type AgentSessionExecutionLocation
} from '../agent-session/lifecycle/agent-session-record'
import { z } from 'zod'
import {
  isAttentionCursor,
  type StructuredAttentionState
} from '../agent-session/view/agent-session-attention'
import {
  isNotificationAttentionAcknowledgement,
  type NotificationAttentionAcknowledgement
} from '../notifications/notification-settings-types'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { parseWorktreeHostIdentity } from '../worktree/host-qualified-identity'
import type { WorkspaceIdentity } from '../window-ownership/window-claims'

export { NOTIFICATION_FACTS } from './backend-control-lane-channels'
export const NOTIFICATION_PHONE = 'desktop:notificationPhone'

export const NotificationFactsSchema = lazyZodSchema(() =>
  z.object({
    owner: z.boolean(),
    bot: z.boolean(),
    phoneSnoozed: z.boolean(),
    slack: z.boolean(),
    workspace: z
      .custom<WorkspaceIdentity>(
        (value) => typeof value === 'string' && parseWorktreeHostIdentity(value) !== null
      )
      .nullable()
  })
)
export type NotificationFacts = z.infer<typeof NotificationFactsSchema>

export const DesktopNoticeSchema = lazyZodSchema(() =>
  z.object({
    op: z.literal('desktopNotice'),
    notice: z.object({
      id: z.string().optional(),
      title: z.string(),
      body: z.string(),
      sound: z
        .object({
          id: z.enum([
            'system',
            'none',
            'two-tone',
            'bong',
            'thump',
            'blip',
            'sonar',
            'blop',
            'ding',
            'clack',
            'beep',
            'custom'
          ]),
          volume: z.number()
        })
        .optional(),
      worktreeId: z.string().optional(),
      paneKey: z.string().optional(),
      botId: z.string().optional()
    })
  })
)

export const NotificationEventSchema = lazyZodSchema(() =>
  z.object({
    op: z.literal('notificationEvent'),
    event: z.union([
      z.object({
        acknowledged: z.custom<NotificationAttentionAcknowledgement>(
          isNotificationAttentionAcknowledgement
        )
      }),
      z.object({
        settled: z.object({
          scope: z.custom<AgentSessionExecutionLocation>(isAgentSessionExecutionLocation),
          sessionId: z.string().min(1),
          pendingPromptIds: z.array(z.string()).readonly(),
          executionHost: z
            .custom<StructuredAttentionState['executionHost']>(
              (v) => typeof v === 'string' && v.startsWith('runtime:')
            )
            .optional(),
          journalCursor: z
            .custom<StructuredAttentionState['journalCursor']>(isAttentionCursor)
            .optional()
        })
      })
    ])
  })
)
export type NotificationEvent = z.infer<typeof NotificationEventSchema>['event']
