import type { PipelineEventCursor, PipelineEventScope } from './pipeline-event-stream-contract'

export function samePipelineEventPartition(left: PipelineEventScope, right: PipelineEventScope) {
  return (
    left.hostId === right.hostId &&
    left.workspaceInstanceId === right.workspaceInstanceId &&
    left.runId === right.runId
  )
}

export function samePipelineEventScope(left: PipelineEventScope, right: PipelineEventScope) {
  return samePipelineEventPartition(left, right) && left.streamGeneration === right.streamGeneration
}

export function samePipelineEventCursor(left: PipelineEventCursor, right: PipelineEventCursor) {
  return samePipelineEventScope(left.scope, right.scope) && left.sequence === right.sequence
}
