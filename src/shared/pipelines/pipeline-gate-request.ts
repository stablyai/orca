export type PipelineGateCheck = { expression: string; passed: boolean }

/** A gate waiting for a person: approving continues the Run, rejecting fails the gate. */
export type PipelineGateRequest = {
  type: 'pipelineGateRequested'
  runId: string
  pipelineId: string
  pipelineName: string
  stageId: string
  attempt: number
  checks: PipelineGateCheck[]
}
