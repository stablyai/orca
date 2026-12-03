import type { WorkflowReleaseKey } from './workflow-contract'

export type WorkflowReleaseSummary = {
  key: WorkflowReleaseKey
  digest: string
  stageCount: number
  commandStageIds?: string[]
}
