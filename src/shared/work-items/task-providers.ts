import { isPluginTaskSourceKey } from '../plugins/frames/plugin-tab-key'

export type TaskProvider = 'github' | 'gitlab' | 'linear' | 'jira'
export type PluginTaskSourceId = `plugin:${string}`
export type TaskSourceId = TaskProvider | PluginTaskSourceId

export const TASK_PROVIDERS: readonly TaskProvider[] = ['github', 'gitlab', 'linear', 'jira']

const TASK_PROVIDER_SET = new Set<TaskProvider>(TASK_PROVIDERS)

export function isTaskProvider(value: unknown): value is TaskProvider {
  return TASK_PROVIDER_SET.has(value as TaskProvider)
}

export function isPluginTaskSourceId(value: unknown): value is PluginTaskSourceId {
  return typeof value === 'string' && isPluginTaskSourceKey(value)
}

export function isTaskSourceId(value: unknown): value is TaskSourceId {
  return isTaskProvider(value) || isPluginTaskSourceId(value)
}

export function normalizeTaskProviderSettings(value: {
  visibleTaskProviders: unknown
  defaultTaskSource: unknown
}): { visibleTaskProviders: TaskProvider[]; defaultTaskSource: TaskSourceId } {
  const visibleTaskProviders = normalizeVisibleTaskProviders(value.visibleTaskProviders)
  if (isPluginTaskSourceId(value.defaultTaskSource)) {
    return { visibleTaskProviders, defaultTaskSource: value.defaultTaskSource }
  }
  const defaultTaskSource = isTaskProvider(value.defaultTaskSource)
    ? value.defaultTaskSource
    : resolveVisibleTaskProvider('github', visibleTaskProviders)

  if (visibleTaskProviders.includes(defaultTaskSource)) {
    return { visibleTaskProviders, defaultTaskSource }
  }

  // Repair older/drifted profiles whose saved default disappeared from the visible list.
  return {
    defaultTaskSource,
    visibleTaskProviders: TASK_PROVIDERS.filter(
      (provider) => provider === defaultTaskSource || visibleTaskProviders.includes(provider)
    )
  }
}

export function normalizeVisibleTaskProviders(value: unknown): TaskProvider[] {
  if (!Array.isArray(value)) {
    return [...TASK_PROVIDERS]
  }

  const normalized: TaskProvider[] = []
  for (const provider of value) {
    if (!TASK_PROVIDER_SET.has(provider as TaskProvider)) {
      continue
    }
    if (!normalized.includes(provider as TaskProvider)) {
      normalized.push(provider as TaskProvider)
    }
  }

  // Keep a selectable source after hydration or manual settings edits.
  return normalized.length > 0 ? normalized : [...TASK_PROVIDERS]
}

export type TaskProviderAvailability = {
  gitlabInstalled: boolean
  linearConnected: boolean
}

export function filterAvailableTaskProviders(
  visibleProviders: readonly TaskProvider[],
  availability: TaskProviderAvailability
): TaskProvider[] {
  const available = visibleProviders.filter((provider) =>
    isTaskProviderAvailable(provider, availability)
  )

  return available.length > 0 ? available : ['github']
}

export function restoreAvailableDefaultTaskProvider(
  visibleProviders: readonly TaskProvider[],
  availability: TaskProviderAvailability,
  preferredProvider: unknown
): TaskProvider[] {
  const available = filterAvailableTaskProviders(visibleProviders, availability)

  // Retain access to a saved default even when other providers become available.
  if (
    isTaskProvider(preferredProvider) &&
    isTaskProviderAvailable(preferredProvider, availability) &&
    !available.includes(preferredProvider)
  ) {
    return TASK_PROVIDERS.filter(
      (provider) => provider === preferredProvider || available.includes(provider)
    )
  }

  return available
}

function isTaskProviderAvailable(
  provider: TaskProvider,
  availability: TaskProviderAvailability
): boolean {
  if (provider === 'github') {
    return true
  }
  if (provider === 'gitlab') {
    return availability.gitlabInstalled
  }
  // Disconnected Jira must remain visible as its own first-time setup entry point.
  if (provider === 'jira') {
    return true
  }
  return availability.linearConnected
}

export function resolveVisibleTaskProvider(
  preferred: TaskSourceId | null | undefined,
  visibleProviders: readonly TaskProvider[]
): TaskProvider {
  if (preferred && isTaskProvider(preferred) && visibleProviders.includes(preferred)) {
    return preferred
  }
  return visibleProviders[0] ?? 'github'
}

export function resolveVisibleTaskSource(
  preferred: TaskSourceId | null | undefined,
  visibleSources: readonly TaskSourceId[]
): TaskSourceId {
  if (preferred && visibleSources.includes(preferred)) {
    return preferred
  }
  return visibleSources[0] ?? 'github'
}

export type PluginTaskSourceRoutingCandidate = {
  sourceKey: PluginTaskSourceId
  title: string
  repoHosts?: readonly string[]
  fallback?: true
}
