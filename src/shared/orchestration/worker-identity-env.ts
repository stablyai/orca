/** Identity env stamped only on worker agent processes `orchestration.workerStart` starts (#53938):
 *  hooks classify their process as a worker for a dispatch without parsing the first message, which
 *  a corrupted, truncated or edited preamble defeats. Never set on lead or owner sessions. */
export const ORCA_DISPATCH_ID_ENV = 'ORCA_DISPATCH_ID'
export const ORCA_TASK_ID_ENV = 'ORCA_TASK_ID'

export function workerIdentityEnv(dispatchId: string, taskId: string): Record<string, string> {
  return { [ORCA_DISPATCH_ID_ENV]: dispatchId, [ORCA_TASK_ID_ENV]: taskId }
}
