// Wire contract for Orca Cloud MCP servers (cloud/apps/sandbox-control/src/mcp-servers/mcp-server-routes.ts,
// behind CLOUD_MCP_SERVERS). A server is the team's (`org`, owners/admins write) or the caller's own (`you`),
// for every Cloud project or one. Header values only travel in a request body; no response carries one back,
// only each header's name and whether a value is stored. Objects are loose so the control plane can add fields.
import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { CLOUD_PROJECT_ID } from './cloud-project-wire'

export const CLOUD_MCP_SERVER_ID = /^mcp_[0-9a-f]{20}$/
export const CLOUD_MCP_SERVER_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/
export const CLOUD_MCP_HEADER_NAME = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/

export type CloudMcpServerOwner = 'org' | 'you'

/** POST /v1/mcp-servers. Strict on the server: only these fields. */
export type CloudMcpServerCreateInput = {
  name: string
  owner: CloudMcpServerOwner
  projectId?: string | null
  agentsOff?: string[]
} & (
  | { transport: 'http'; url: string; headers?: Record<string, string> }
  | { transport: 'command'; command: string; args?: string[]; envNames?: string[] }
)

/** PATCH /v1/mcp-servers/:id. `headers`: a value sets that header, null removes it, one not named stays. */
export type CloudMcpServerUpdateInput = {
  name?: string
  projectId?: string | null
  url?: string
  command?: string
  args?: string[]
  envNames?: string[]
  agentsOff?: string[]
  headers?: Record<string, string | null>
  expectedRevision?: number
}

export const CloudMcpServerViewSchema = lazyZodSchema(() =>
  z.looseObject({
    id: z.string().regex(CLOUD_MCP_SERVER_ID),
    name: z.string(),
    owner: z.enum(['org', 'you']),
    projectId: z.string().regex(CLOUD_PROJECT_ID).nullable(),
    transport: z.enum(['http', 'command']),
    url: z.string().nullable(),
    command: z.string().nullable(),
    args: z.array(z.string()),
    headers: z.array(z.looseObject({ name: z.string(), hasValue: z.boolean() })),
    envNames: z.array(z.string()),
    auth: z.enum(['none', 'headers', 'oauth']).catch('none'),
    /** Orca Cloud holds a sign-in for it: who and when, never a token. Absent from older control planes. */
    signIn: z
      .looseObject({ signedInBy: z.string(), signedInAt: z.number() })
      .nullable()
      .catch(null)
      .optional(),
    agentsOff: z.array(z.string()),
    revision: z.number().int().positive(),
    canWrite: z.boolean(),
    updatedAt: z.number().int().nonnegative(),
    updatedBy: z.string()
  })
)
export type CloudMcpServerView = z.infer<typeof CloudMcpServerViewSchema>

export const CloudMcpServerListResponseSchema = lazyZodSchema(() =>
  z.looseObject({ servers: z.array(CloudMcpServerViewSchema), canWriteOrg: z.boolean() })
)
export type CloudMcpServerListResponse = z.infer<typeof CloudMcpServerListResponseSchema>

export const CloudMcpServerResponseSchema = lazyZodSchema(() =>
  z.looseObject({ server: CloudMcpServerViewSchema })
)
export const CloudMcpServerDeletedResponseSchema = lazyZodSchema(() =>
  z.looseObject({ deleted: z.literal(true) })
)

export const CloudMcpSignInStartSchema = lazyZodSchema(() =>
  z.looseObject({ flowId: z.string(), authorizeUrl: z.string().url(), expiresAt: z.number() })
)
export type CloudMcpSignInStart = z.infer<typeof CloudMcpSignInStartSchema>
export const CloudMcpSignedInSchema = lazyZodSchema(() =>
  z.looseObject({ signedIn: z.literal(true) })
)
export const CloudMcpSignedOutSchema = lazyZodSchema(() =>
  z.looseObject({ signedOut: z.literal(true) })
)
