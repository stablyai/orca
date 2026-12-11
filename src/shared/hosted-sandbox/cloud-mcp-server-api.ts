// `window.api.orcaCloudMcp`: Orca Cloud MCP servers (P2). Main holds the token and reads this computer's
// saved values; the renderer sees each header's name and whether Cloud holds a value, never a value.
import type {
  OrcaCloudEnvironmentError,
  OrcaCloudEnvironmentResult
} from './hosted-environment-api'
import { hostedEnvironmentErrorMessage } from './hosted-environment-errors'
import type {
  CloudMcpServerListResponse,
  CloudMcpServerOwner,
  CloudMcpServerUpdateInput,
  CloudMcpServerView
} from './cloud-mcp-server-wire'

export type OrcaCloudMcpResult<T> = OrcaCloudEnvironmentResult<T>
export type { CloudMcpServerListResponse, CloudMcpServerView }

/** Where a server of this computer goes on Orca Cloud. */
export type OrcaCloudMcpPublish = {
  owner: CloudMcpServerOwner
  /** A Cloud project id (a desktop Project's `cloudTarget`), or null for every project. */
  projectId: string | null
  /**
   * The person agreed to send this server's saved header values to Orca Cloud. Without it a server that
   * has saved values is refused (`values_not_sent`), never sent bare.
   */
  sendValues: boolean
}

export type OrcaCloudMcpApi = {
  /** Orca Cloud is set up in this build. */
  isAvailable: () => Promise<boolean>
  list: () => Promise<OrcaCloudMcpResult<CloudMcpServerListResponse>>
  /** Adds one of this computer's servers (local host list id) to Orca Cloud. */
  publish: (
    localServerId: string,
    to: OrcaCloudMcpPublish
  ) => Promise<OrcaCloudMcpResult<CloudMcpServerView>>
  /** Header values in `patch.headers` go straight to Orca Cloud; nothing keeps or logs them here. */
  update: (
    id: string,
    patch: CloudMcpServerUpdateInput
  ) => Promise<OrcaCloudMcpResult<CloudMcpServerView>>
  remove: (id: string) => Promise<OrcaCloudMcpResult<void>>
}

const REASON_MESSAGES: Record<string, string> = {
  name_taken: 'Orca Cloud already has a server with this name here. Rename one of them.',
  org_admin_required: 'Only owners and admins can change your team’s servers in Orca Cloud.',
  stale_revision: 'Someone else changed this server in Orca Cloud at the same time. Try again.',
  project_not_found: 'That project isn’t on Orca Cloud.',
  invalid_url: 'Orca Cloud takes a public https address without a user name or password.',
  reserved_host:
    'This address is used for another Orca Cloud credential, so it can’t be an MCP server.',
  invalid_header:
    'Header names use letters, digits and dashes. Host and Content-Length are set by Orca.',
  invalid_command: 'The command and its arguments can’t contain line breaks.',
  invalid_name: 'Server names use letters, digits, dashes and underscores.',
  server_limit: 'Orca Cloud takes up to 50 servers per owner.',
  secrets_not_configured: 'Orca Cloud can’t store values right now. Try again later.',
  values_not_sent: 'This server sends saved values. Allow sending them to Orca Cloud to add it.',
  needs_sign_in: 'Servers you sign in to can’t move to Orca Cloud yet.',
  value_too_large: 'Header values can be up to 8 KB.'
}

export function cloudMcpError(code: string, reason?: string | null): OrcaCloudEnvironmentError {
  return {
    code,
    ...(reason ? { reason } : {}),
    message: (reason && REASON_MESSAGES[reason]) || hostedEnvironmentErrorMessage(code, reason)
  }
}
