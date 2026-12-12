import { NESTED_WORKER_MAX_DEPTH_DEFAULT } from '../orchestration/workers/nested-worker-depth'
import { DEFAULT_WORKER_AUTO_CLOSE_MINUTES } from '../orchestration/workers/worker-auto-close'
import type { GlobalSettings } from './global-settings-types'

export const DEFAULT_ORCHESTRATION_SETTINGS = {
  nestedWorkerMaxDepth: NESTED_WORKER_MAX_DEPTH_DEFAULT,
  nestedWorkerMaxDepthDefaultedToFour: true,
  orchestrationWorkerAutoReleaseEnabled: true,
  orchestrationWorkerAutoReleaseMinutes: DEFAULT_WORKER_AUTO_CLOSE_MINUTES,
  orchestrationCoordinatorApprovalsEnabled: false
} satisfies Partial<GlobalSettings>
