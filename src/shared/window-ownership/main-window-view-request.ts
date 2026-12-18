import type { ExecutionHostId } from '../execution-host/execution-host'
import { isTaskProvider, type TaskProvider } from '../work-items/task-providers'
import { isNonEmptyString, isPlainObject, parseExactHostId } from './window-claim-codec'

export const MAIN_WINDOW_APP_VIEWS = [
  'settings',
  'tasks',
  'automations',
  'skills',
  'artifacts',
  'mobile',
  'plugins',
  'activity',
  'app-update'
] as const

export type MainWindowAppView = (typeof MAIN_WINDOW_APP_VIEWS)[number]

export type MainWindowAutomationRunNavigation = {
  readonly automationId: string
  readonly runId: string | null
  readonly hostId: ExecutionHostId
}

export type MainWindowAutomationBotFilter = {
  readonly workspaceId: string
  readonly name: string
  readonly hostId: ExecutionHostId
}

export type OpenInMainWindowRequest = {
  readonly view: MainWindowAppView
  readonly settingsTarget?: unknown
  readonly automationRunNavigation?: MainWindowAutomationRunNavigation
  readonly automationBotFilter?: MainWindowAutomationBotFilter
  readonly taskPreselectedRepoId?: string
  readonly taskReplaceRepoSelection?: boolean
  readonly taskSource?: TaskProvider
}

const MAIN_WINDOW_APP_VIEW_SET: ReadonlySet<string> = new Set(MAIN_WINDOW_APP_VIEWS)

export function isMainWindowAppView(value: unknown): value is MainWindowAppView {
  return typeof value === 'string' && MAIN_WINDOW_APP_VIEW_SET.has(value)
}

function parseAutomationRunNavigation(raw: unknown): MainWindowAutomationRunNavigation | null {
  if (!isPlainObject(raw)) {
    return null
  }
  const hostId = parseExactHostId(raw.hostId)
  if (
    !hostId ||
    !isNonEmptyString(raw.automationId) ||
    (raw.runId !== null && !isNonEmptyString(raw.runId))
  ) {
    return null
  }
  return { automationId: raw.automationId, runId: raw.runId, hostId }
}

function parseAutomationBotFilter(raw: unknown): MainWindowAutomationBotFilter | null {
  if (!isPlainObject(raw)) {
    return null
  }
  const hostId = parseExactHostId(raw.hostId)
  if (!hostId || !isNonEmptyString(raw.workspaceId) || typeof raw.name !== 'string') {
    return null
  }
  return { workspaceId: raw.workspaceId, name: raw.name, hostId }
}

export function parseOpenInMainWindowRequest(raw: unknown): OpenInMainWindowRequest | null {
  if (!isPlainObject(raw) || !('view' in raw)) {
    return null
  }
  const view: unknown = raw.view
  if (!isMainWindowAppView(view)) {
    return null
  }
  const settingsTarget: unknown = 'settingsTarget' in raw ? raw.settingsTarget : undefined
  const automationRunNavigation =
    raw.automationRunNavigation !== undefined
      ? parseAutomationRunNavigation(raw.automationRunNavigation)
      : undefined
  if (raw.automationRunNavigation !== undefined && !automationRunNavigation) {
    return null
  }
  const automationBotFilter =
    raw.automationBotFilter !== undefined
      ? parseAutomationBotFilter(raw.automationBotFilter)
      : undefined
  if (raw.automationBotFilter !== undefined && !automationBotFilter) {
    return null
  }
  const taskPreselectedRepoId =
    raw.taskPreselectedRepoId !== undefined
      ? isNonEmptyString(raw.taskPreselectedRepoId)
        ? raw.taskPreselectedRepoId
        : null
      : undefined
  if (raw.taskPreselectedRepoId !== undefined && !taskPreselectedRepoId) {
    return null
  }
  if (
    raw.taskReplaceRepoSelection !== undefined &&
    typeof raw.taskReplaceRepoSelection !== 'boolean'
  ) {
    return null
  }
  const taskReplaceRepoSelection = raw.taskReplaceRepoSelection
  const taskSource =
    raw.taskSource !== undefined
      ? isTaskProvider(raw.taskSource)
        ? raw.taskSource
        : null
      : undefined
  if (raw.taskSource !== undefined && !taskSource) {
    return null
  }
  return {
    view,
    ...(settingsTarget !== undefined ? { settingsTarget } : {}),
    ...(automationRunNavigation ? { automationRunNavigation } : {}),
    ...(automationBotFilter ? { automationBotFilter } : {}),
    ...(taskPreselectedRepoId ? { taskPreselectedRepoId } : {}),
    ...(taskReplaceRepoSelection !== undefined ? { taskReplaceRepoSelection } : {}),
    ...(taskSource ? { taskSource } : {})
  }
}
