/** Why a cloud worker was not started. Each reaches the CLI as its own code. */
export const CLOUD_WORKER_ERROR_CODES = [
  'cloud_worker_nested',
  'cloud_workers_off',
  'cloud_worker_plan_mode',
  'cloud_worker_needs_chat',
  'cloud_worker_limit',
  'cloud_worker_other_vendor',
  'cloud_worker_unsupported',
  'cloud_worker_no_repository',
  'cloud_worker_commit_not_pushed',
  'cloud_chat_not_a_worker'
] as const

export type CloudWorkerErrorCode = (typeof CLOUD_WORKER_ERROR_CODES)[number]
