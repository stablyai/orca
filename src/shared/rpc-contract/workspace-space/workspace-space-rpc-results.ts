import type { WorkspaceSpaceAnalyzeResult } from '../../workspace-disk-space/workspace-space-types'
import type {
  SpaceReclaimApplyResult,
  SpaceReclaimScanResult
} from '../../workspace-disk-space/space-reclaim-types'

export type WorkspaceSpaceRpcResults = {
  'workspaceSpace.analyze': WorkspaceSpaceAnalyzeResult
  'workspaceSpace.reclaimScan': SpaceReclaimScanResult
  'workspaceSpace.reclaimApply': SpaceReclaimApplyResult
}
