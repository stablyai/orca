import type {
  WorkspacePortHostScanResult,
  WorkspacePortKillResult,
  WorkspacePortPageProbeResult,
  WorkspacePortScanResult
} from '../../workspace/ports/workspace-ports'

export type WorkspacePortRpcResults = {
  'workspacePorts.kill': WorkspacePortKillResult
  'workspacePorts.killHost': WorkspacePortKillResult
  'workspacePorts.probePage': WorkspacePortPageProbeResult
  'workspacePorts.scan': WorkspacePortScanResult
  'workspacePorts.scanHost': WorkspacePortHostScanResult
}
