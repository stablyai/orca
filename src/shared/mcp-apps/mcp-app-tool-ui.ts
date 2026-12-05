import {
  isMcpAppRecord,
  MCP_APP_NAME_MAX_LENGTH,
  MCP_APP_VIEW_URI_MAX_LENGTH,
  MCP_APP_VIEW_URI_SCHEME
} from './mcp-app-protocol'

export type McpAppToolAudience = 'model' | 'app'

/** What a tool's `_meta` says about its view. */
export type McpAppToolUi = {
  /** The `ui://` resource that draws the tool's result, or null when the tool has no view. */
  resourceUri: string | null
  /** Who may call the tool; the specification's default is both. */
  visibility: readonly McpAppToolAudience[]
}

/** The marker a transcript tool call carries when its tool has a view. */
export type NativeChatMcpApp = { server: string; tool: string; resourceUri: string }

const DEFAULT_VISIBILITY: readonly McpAppToolAudience[] = ['model', 'app']
const LEGACY_RESOURCE_URI_KEY = 'ui/resourceUri'

export function isMcpAppViewUri(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > MCP_APP_VIEW_URI_SCHEME.length &&
    value.length <= MCP_APP_VIEW_URI_MAX_LENGTH &&
    value.startsWith(MCP_APP_VIEW_URI_SCHEME)
  )
}

function readVisibility(ui: Record<string, unknown>): readonly McpAppToolAudience[] {
  const { visibility } = ui
  if (visibility === undefined || visibility === null) {
    return DEFAULT_VISIBILITY
  }
  if (!Array.isArray(visibility)) {
    return []
  }
  const audiences: McpAppToolAudience[] = []
  for (const audience of ['model', 'app'] as const) {
    if (visibility.includes(audience)) {
      audiences.push(audience)
    }
  }
  return audiences
}

/** Reads `_meta.ui` and the deprecated flat `_meta["ui/resourceUri"]` of a tool definition. */
export function readMcpAppToolUi(meta: unknown): McpAppToolUi {
  if (!isMcpAppRecord(meta)) {
    return { resourceUri: null, visibility: DEFAULT_VISIBILITY }
  }
  const ui = meta.ui
  if (ui !== undefined && ui !== null && !isMcpAppRecord(ui)) {
    // A `ui` that is not an object names no audience: fail closed.
    return { resourceUri: null, visibility: [] }
  }
  const modern = isMcpAppRecord(ui) ? ui.resourceUri : undefined
  const candidate = modern ?? meta[LEGACY_RESOURCE_URI_KEY]
  return {
    resourceUri: isMcpAppViewUri(candidate) ? candidate : null,
    visibility: isMcpAppRecord(ui) ? readVisibility(ui) : DEFAULT_VISIBILITY
  }
}

function isName(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MCP_APP_NAME_MAX_LENGTH
}

/** The marker as read back from a transcript item; null for anything malformed. */
export function readNativeChatMcpApp(value: unknown): NativeChatMcpApp | null {
  if (!isMcpAppRecord(value)) {
    return null
  }
  const { server, tool, resourceUri } = value
  return isName(server) && isName(tool) && isMcpAppViewUri(resourceUri)
    ? { server, tool, resourceUri }
    : null
}
