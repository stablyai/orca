import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import type {
  McpAppSnapshot,
  McpAppToolResult
} from '../../native-chat/mcp-apps/native-chat-mcp-app'
import { SessionId } from './structured-agent-session-identifiers'

// The host reads the app's server from this journal row, never from the caller.
const ItemId = lazyZodSchema(() => z.string().min(1).max(1024))
const AppRow = () => ({
  sessionId: SessionId,
  itemId: ItemId,
  legacyRow: z.string().min(1).max(64).optional(),
  viewId: z.string().min(1).max(64).optional()
})

export const AgentSessionMcpAppDocumentParams = lazyZodSchema(() =>
  z
    .object({
      ...AppRow(),
      checkPreview: z.literal(true).optional(),
      htmlOffset: z
        .number()
        .int()
        .min(0)
        .max(4 * 1024 * 1024)
        .optional(),
      revision: z.string().max(64).optional()
    })
    .strict()
)

const unassignedSlot = /^[a-f0-9]{32}-?[a-f0-9]{32}$/

export const AgentSessionMcpAppCallToolParams = lazyZodSchema(() =>
  z.union([
    z
      .object({
        ...AppRow(),
        name: z.string().min(1).max(512),
        arguments: z.record(z.string(), z.unknown()),
        confirmed: z.literal(true).optional(),
        acknowledgesDelivery: z.literal(true).optional(),
        attemptId: z.string().uuid().optional()
      })
      .strict(),
    z.object({ ...AppRow(), inspectOutcome: z.literal(true) }).strict(),
    z.object({ ...AppRow(), acknowledge: z.string().uuid() }).strict(),
    z.strictObject({
      sessionId: SessionId,
      inspectChatOutcomes: z.literal(true),
      after: z
        .string()
        .regex(/^[a-f0-9]{32}$/)
        .optional()
    }),
    z.strictObject({
      sessionId: SessionId,
      acknowledgeChatOutcome: z.string().uuid(),
      slot: z.string().regex(/^[a-f0-9]{32}$/)
    }),
    z.strictObject({
      sessionId: SessionId,
      unassigned: z.literal(true),
      inspectChatOutcomes: z.literal(true),
      after: z.string().regex(unassignedSlot).optional()
    }),
    z.strictObject({
      sessionId: SessionId,
      unassigned: z.literal(true),
      acknowledgeChatOutcome: z.string().uuid(),
      slot: z.string().regex(unassignedSlot)
    })
  ])
)

export const AgentSessionMcpAppReadResourceParams = lazyZodSchema(() =>
  z.object({ ...AppRow(), uri: z.string().min(1).max(4096) }).strict()
)

// The app's own words for its agent: MCP text blocks, or one object read as JSON.
export const AgentSessionMcpAppModelContextParams = lazyZodSchema(() =>
  z
    .object({
      ...AppRow(),
      inspect: z.literal(true).optional(),
      removeIf: z.string().uuid().optional(),
      content: z
        .array(z.object({ type: z.literal('text'), text: z.string() }).passthrough())
        .max(64)
        .optional(),
      structuredContent: z.record(z.string(), z.unknown()).optional()
    })
    .strict()
)

export type AgentSessionMcpAppDocumentResult =
  | {
      ok: true
      snapshot: McpAppSnapshot
      legacyRow?: string
      supportsAttemptId?: true
      htmlLength?: number
      revision?: string
    }
  /** `gone`: the snapshot is no longer stored on the chat's host. */
  | { ok: false; reason: 'not-an-app' | 'gone' }

export type AgentSessionMcpAppRequestResult<T> =
  | { ok: true; value: T }
  | { ok: false; message: string }

export type McpAppChatOutcomes = {
  hasUnassigned?: boolean
  calls: { slot: string; receipt: string; tool: string; startedAt?: number; running: boolean }[]
  next?: string
  unreadable?: boolean
}

/** `confirm`: the agent would run this tool unasked, so the person confirms it, then the client asks again. */
export type AgentSessionMcpAppCallToolResult = (
  | AgentSessionMcpAppRequestResult<McpAppToolResult>
  | {
      ok: false
      message: string
      unknownOutcome: true
      notDispatched?: true
      previousTool?: string
      attemptId?: string
    }
  | { ok: false; message: string; confirm: { tool: string } }
) & { receipt?: string; outcomes?: McpAppChatOutcomes }
export type AgentSessionMcpAppReadResourceResult = AgentSessionMcpAppRequestResult<unknown>
export type PendingMcpAppContext = { id: string; text: string; inFlight: boolean }
export type McpAppContextInspection = PendingMcpAppContext | 'not-removed' | null
export type AgentSessionMcpAppModelContextResult =
  AgentSessionMcpAppRequestResult<McpAppContextInspection>
