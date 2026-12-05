import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import {
  MCP_APP_NAME_MAX_LENGTH,
  MCP_APP_VIEW_URI_MAX_LENGTH
} from '../../mcp-apps/mcp-app-protocol'
import {
  MCP_APP_VIEW_ARGUMENTS_MAX_BYTES,
  MCP_APP_VIEW_HTML_MAX_BYTES,
  mcpAppUtf8ByteLength
} from '../../mcp-apps/mcp-app-view-record'
import { SessionId } from './structured-agent-session-identifiers'

// A view is read and served on the host that runs its chat's agent; a client names the tool call only.

/** The transcript's id of the tool call the view belongs to. */
const CallId = lazyZodSchema(() => z.string().min(1).max(512))

export const ReadMcpAppViewParams = lazyZodSchema(() =>
  z
    .object({
      sessionId: SessionId,
      callId: CallId,
      // The client already holds the document and asks for the call's input and result only.
      withoutHtml: z.boolean().optional(),
      // A later page of a document too large for one reply.
      htmlOffset: z.number().int().min(0).max(MCP_APP_VIEW_HTML_MAX_BYTES).optional()
    })
    .strict()
)

export const CallMcpAppViewToolParams = lazyZodSchema(() =>
  z
    .object({
      sessionId: SessionId,
      callId: CallId,
      name: z.string().min(1).max(MCP_APP_NAME_MAX_LENGTH),
      arguments: z
        .record(z.string(), z.unknown())
        .refine(
          (value) =>
            mcpAppUtf8ByteLength(JSON.stringify(value)) <= MCP_APP_VIEW_ARGUMENTS_MAX_BYTES,
          'Tool arguments are too large'
        )
        .optional()
    })
    .strict()
)

export const ReadMcpAppViewResourceParams = lazyZodSchema(() =>
  z
    .object({
      sessionId: SessionId,
      callId: CallId,
      uri: z.string().min(1).max(MCP_APP_VIEW_URI_MAX_LENGTH)
    })
    .strict()
)
