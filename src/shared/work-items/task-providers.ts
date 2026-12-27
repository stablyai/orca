export type TaskProvider = 'github' | 'gitlab' | 'linear' | 'jira'

export type TaskIntegrationProvider = Extract<TaskProvider, 'jira' | 'linear'>

export type TaskIntegrationVisibility = {
  jiraIntegrationVisible?: boolean
  linearIntegrationVisible?: boolean
}

export function isTaskIntegrationVisible(
  settings: TaskIntegrationVisibility | null | undefined,
  provider: string
): boolean {
  if (provider === 'jira' || provider === 'linear') {
    return settings?.[`${provider}IntegrationVisible`] !== false
  }
  return true
}

export const TASK_PROVIDERS: readonly TaskProvider[] = ['github', 'gitlab', 'linear', 'jira']

const TASK_PROVIDER_SET = new Set<TaskProvider>(TASK_PROVIDERS)

export function isTaskProvider(value: unknown): value is TaskProvider {
  return TASK_PROVIDER_SET.has(value as TaskProvider)
}

export function normalizeTaskProviderSettings(value: {
  visibleTaskProviders: unknown
  defaultTaskSource: unknown
}): { visibleTaskProviders: TaskProvider[]; defaultTaskSource: TaskProvider } {
  const visibleTaskProviders = normalizeVisibleTaskProviders(value.visibleTaskProviders)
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

export function resolveIntegrationVisibleTaskProviders(
  preferredProviders: readonly TaskProvider[],
  integrationVisibility?: TaskIntegrationVisibility | null
): TaskProvider[] {
  const visible = preferredProviders.filter((provider) =>
    isTaskIntegrationVisible(integrationVisibility, provider)
  )
  return visible.length > 0 ? visible : ['github']
}

export function hideTaskProviderPreference(
  preferredProviders: readonly TaskProvider[],
  defaultProvider: TaskProvider,
  provider: TaskProvider,
  integrationVisibility?: TaskIntegrationVisibility | null
): { visibleTaskProviders: TaskProvider[]; defaultTaskSource: TaskProvider } {
  const remaining = preferredProviders.filter((entry) => entry !== provider)
  // An empty preference means all providers, so explicitly retain a fallback.
  const visibleTaskProviders: TaskProvider[] = remaining.length > 0 ? remaining : ['github']
  const candidates = visibleTaskProviders.includes(defaultProvider)
    ? visibleTaskProviders
    : resolveIntegrationVisibleTaskProviders(visibleTaskProviders, integrationVisibility)
  return {
    visibleTaskProviders,
    defaultTaskSource: resolveVisibleTaskProvider(defaultProvider, candidates)
  }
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
  preferredProvider: unknown,
  integrationVisibility?: TaskIntegrationVisibility | null
): TaskProvider[] {
  const available = filterAvailableTaskProviders(
    visibleProviders.filter((provider) =>
      isTaskIntegrationVisible(integrationVisibility, provider)
    ),
    availability
  )

  // Retain access to a saved default even when other providers become available.
  if (
    isTaskProvider(preferredProvider) &&
    isTaskIntegrationVisible(integrationVisibility, preferredProvider) &&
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
  preferred: TaskProvider | null | undefined,
  visibleProviders: readonly TaskProvider[]
): TaskProvider {
  if (preferred && visibleProviders.includes(preferred)) {
    return preferred
  }
  return visibleProviders[0] ?? 'github'
}
