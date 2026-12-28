// Share whole English translation pieces for desktop/mobile roster wording.

import { englishCopyText, type CopyValues } from '../../../i18n/counted-copy-english'

export const BACKGROUND_TASK_COPY = {
  stop: 'Stop',
  stopTask: 'Stop {{value0}}',
  agent: 'Background agent',
  workflow: 'Background workflow',
  command: 'Background command',
  monitor: 'Background monitor',
  task: 'Background task',
  detailsUnavailable: 'Task details are unavailable for this session.',
  outputFile: 'Output: {{value0}}',
  stateWorking: 'working',
  stateMonitoring: 'monitoring',
  stateWaiting: 'waiting',
  stateBlocked: 'blocked',
  stateDone: 'done',
  stateIdle: 'stopped',
  // Settled unknown or out of contact: claims neither an exit nor a coming update.
  stateUnverifiable: 'status unavailable',
  reasonWaiting: 'needs approval',
  reasonBlocked: 'failed',
  groupAgents: 'Agents',
  groupShell: 'Shell',
  groupMonitors: 'Monitors',
  groupWorkflows: 'Workflows',
  groupTasks: 'Tasks'
} as const satisfies Record<string, string>

export type BackgroundTaskCopyId = keyof typeof BACKGROUND_TASK_COPY

export type BackgroundTaskCopyValues = Pick<CopyValues, 'value0'>

/** One piece in the reader's language, its placeholders filled. */
export type BackgroundTaskSay = (
  id: BackgroundTaskCopyId,
  values?: BackgroundTaskCopyValues
) => string

/** Any surface without translations. */
export const sayBackgroundTaskEnglish: BackgroundTaskSay = (id, values) =>
  englishCopyText(BACKGROUND_TASK_COPY[id], values)
