import type { ExecutionHostId } from '../execution-host/execution-host'
import { isPluginPanelTabKey } from '../plugins/frames/plugin-tab-key'
import { isPlainRecord } from '../validation/plain-record'
import { isNonEmptyString, parseExactHostId } from './window-claim-codec'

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
  /** What Tasks opens on: a source, or one issue or review. */
  readonly taskTarget?: unknown
  readonly automationRunNavigation?: MainWindowAutomationRunNavigation
  readonly automationBotFilter?: MainWindowAutomationBotFilter
  /** With `plugins`: the plugin page to open, by tab key, instead of the catalog. */
  readonly pluginPage?: string
}

const MAIN_WINDOW_APP_VIEW_SET: ReadonlySet<string> = new Set(MAIN_WINDOW_APP_VIEWS)

export function isMainWindowAppView(value: unknown): value is MainWindowAppView {
  return typeof value === 'string' && MAIN_WINDOW_APP_VIEW_SET.has(value)
}

function parseAutomationRunNavigation(raw: unknown): MainWindowAutomationRunNavigation | null {
  if (!isPlainRecord(raw)) {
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
  if (!isPlainRecord(raw)) {
    return null
  }
  const hostId = parseExactHostId(raw.hostId)
  if (!hostId || !isNonEmptyString(raw.workspaceId) || typeof raw.name !== 'string') {
    return null
  }
  return { workspaceId: raw.workspaceId, name: raw.name, hostId }
}

export function parseOpenInMainWindowRequest(raw: unknown): OpenInMainWindowRequest | null {
  if (!isPlainRecord(raw) || !('view' in raw)) {
    return null
  }
  const view: unknown = raw.view
  if (!isMainWindowAppView(view)) {
    return null
  }
  const settingsTarget: unknown = 'settingsTarget' in raw ? raw.settingsTarget : undefined
  const taskTarget: unknown = 'taskTarget' in raw ? raw.taskTarget : undefined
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
  return {
    view,
    ...(settingsTarget !== undefined ? { settingsTarget } : {}),
    ...(isPlainRecord(taskTarget) ? { taskTarget } : {}),
    ...(automationRunNavigation ? { automationRunNavigation } : {}),
    ...(automationBotFilter ? { automationBotFilter } : {}),
    ...(isNonEmptyString(raw.pluginPage) && isPluginPanelTabKey(raw.pluginPage)
      ? { pluginPage: raw.pluginPage }
      : {})
  }
}
