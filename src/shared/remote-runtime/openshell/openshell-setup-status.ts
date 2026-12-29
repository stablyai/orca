import type { OpenShellGateway, OpenShellGatewayStatus } from './openshell-cli-output'

export const OPENSHELL_INSTALL_DOCS_URL =
  'https://docs.nvidia.com/openshell/latest/about/installation'

export type OpenShellSetupStatus = {
  /** Null when no `openshell` executable is on PATH. */
  cli: { path: string; version: string } | null
  gateways: OpenShellGateway[]
  /** The gateway sandboxes will use (the setting, else the active one); null when unreadable. */
  gateway: OpenShellGatewayStatus | null
  /** The CLI's own words when that gateway is not connected. */
  error: string | null
}
