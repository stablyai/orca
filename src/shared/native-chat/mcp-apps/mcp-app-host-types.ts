import type { McpAppCsp, McpAppToolResult } from './native-chat-mcp-app'
import type { McpAppDisplayMode, McpAppHostExtras } from './mcp-app-host-extras'
type Params = Record<string, unknown>
export type McpAppHostContext = {
  theme: 'light' | 'dark'
  styles: { variables: Record<string, string> }
  displayMode: McpAppDisplayMode
  availableDisplayModes: McpAppDisplayMode[]
  /** `maxHeight` while the frame grows to the app's height; `height` when it fills a fixed box. */
  containerDimensions: { width: number; maxHeight: number } | { width: number; height: number }
  platform: 'desktop' | 'web' | 'mobile'
  locale: string
  timeZone: string
  userAgent: string
  deviceCapabilities: { touch: boolean; hover: boolean }
  toolInfo?: { tool: Record<string, unknown> }
}

export type McpAppDelivery = (received: boolean) => void
export type AfterMcpAppDelivery = (notify: McpAppDelivery) => void

export type McpAppHostOptions = {
  appVersion: string
  readOnly?: boolean
  resourcesOnly?: boolean
  toolsDisabled?: boolean
  csp: McpAppCsp | undefined
  post: (message: unknown, notify?: McpAppDelivery) => void
  hostContext: () => McpAppHostContext
  callTool: (
    name: string,
    args: Params,
    signal: AbortSignal,
    afterDelivery: AfterMcpAppDelivery
  ) => Promise<McpAppToolResult>
  readResource: (uri: string, signal: AbortSignal) => Promise<unknown>
  openLink: (url: string, signal: AbortSignal) => Promise<void>
  onSizeChanged: (height: number) => void
  onRequestTeardown: () => void
  extras?: McpAppHostExtras
}

export type McpAppHost = {
  /** One message the app posted; the document link has already confirmed its sender. */
  receive: (data: unknown, trackOpen?: (opening: Promise<void>) => void) => void
  setToolCall: (call: {
    input: unknown
    result: McpAppToolResult | null
    cancelled?: string
    verifiedResources?: boolean
  }) => void
  updateHostContext: () => void
  /** Asks the app to wrap up (`ui/resource-teardown`), then disposes; bounded by a timeout. */
  teardown: () => Promise<void>
  dispose: () => void
}
