/** Desktop runtime status, window-graph sync, and browser-driver IPC invoke channels owned by backend. */
export const BACKEND_WINDOW_GRAPH_IPC_INVOKE_CHANNELS = [
  'runtime:getStatus',
  'runtime:syncWindowGraph',
  'runtime:syncAgentStatus',
  'runtime:getClientHostedBrowserRows',
  'runtime:getBrowserRemoteViewerPages',
  'runtime:getBrowserDrivers',
  'runtime:reclaimBrowserForDesktop'
] as const

export type BackendWindowGraphIpcInvokeChannel =
  (typeof BACKEND_WINDOW_GRAPH_IPC_INVOKE_CHANNELS)[number]
