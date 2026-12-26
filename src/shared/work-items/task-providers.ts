export type TaskProvider = 'github' | 'gitlab' | 'linear' | 'jira'

export const TASK_PROVIDERS: readonly TaskProvider[] = ['github', 'gitlab', 'linear', 'jira']

// Local CLI sources can only be selected in the desktop app.
export type DesktopTaskProvider = TaskProvider | 'lark'
export const DESKTOP_TASK_PROVIDERS: readonly DesktopTaskProvider[] = [...TASK_PROVIDERS, 'lark']

const TASK_PROVIDER_SET = new Set<TaskProvider>(TASK_PROVIDERS)

export function isTaskProvider(value: unknown): value is TaskProvider {
  return TASK_PROVIDER_SET.has(value as TaskProvider)
}

export function isDesktopTaskProvider(value: unknown): value is DesktopTaskProvider {
  return value === 'lark' || isTaskProvider(value)
}

export function normalizeTaskProviderSettings(value: {
  visibleTaskProviders: unknown
  defaultTaskSource: unknown
}): { visibleTaskProviders: DesktopTaskProvider[]; defaultTaskSource: DesktopTaskProvider } {
  const visibleTaskProviders = normalizeDesktopTaskProviders(value.visibleTaskProviders)
  const defaultTaskSource = isDesktopTaskProvider(value.defaultTaskSource)
    ? value.defaultTaskSource
    : resolveVisibleTaskProvider('github', visibleTaskProviders)

  if (visibleTaskProviders.includes(defaultTaskSource)) {
    return { visibleTaskProviders, defaultTaskSource }
  }

  // Repair older/drifted profiles whose saved default disappeared from the visible list.
  return {
    defaultTaskSource,
    visibleTaskProviders: DESKTOP_TASK_PROVIDERS.filter(
      (provider) => provider === defaultTaskSource || visibleTaskProviders.includes(provider)
    )
  }
}

export function normalizeDesktopTaskProviders(value: unknown): DesktopTaskProvider[] {
  if (!Array.isArray(value)) {
    return [...DESKTOP_TASK_PROVIDERS]
  }

  const normalized: DesktopTaskProvider[] = []
  for (const provider of value) {
    if (!isDesktopTaskProvider(provider)) {
      continue
    }
    if (!normalized.includes(provider)) {
      normalized.push(provider)
    }
  }

  // Keep a selectable source after hydration or manual settings edits.
  return normalized.length > 0 ? normalized : [...DESKTOP_TASK_PROVIDERS]
}

export function normalizeVisibleTaskProviders(value: unknown): TaskProvider[] {
  const providers = normalizeDesktopTaskProviders(value).filter(isTaskProvider)
  return providers.length > 0 ? providers : [...TASK_PROVIDERS]
}

export type TaskProviderAvailability = {
  gitlabInstalled: boolean
  linearConnected: boolean
}

export function filterAvailableTaskProviders<T extends DesktopTaskProvider>(
  visibleProviders: readonly T[],
  availability: TaskProviderAvailability
): (T | 'github')[] {
  const available = visibleProviders.filter((provider) =>
    isTaskProviderAvailable(provider, availability)
  )

  return available.length > 0 ? available : ['github']
}

export function restoreAvailableDefaultTaskProvider(
  visibleProviders: readonly DesktopTaskProvider[],
  availability: TaskProviderAvailability,
  preferredProvider: unknown
): DesktopTaskProvider[] {
  const available = filterAvailableTaskProviders(visibleProviders, availability)

  // Retain access to a saved default even when other providers become available.
  if (
    isDesktopTaskProvider(preferredProvider) &&
    isTaskProviderAvailable(preferredProvider, availability) &&
    !available.includes(preferredProvider)
  ) {
    return DESKTOP_TASK_PROVIDERS.filter(
      (provider) => provider === preferredProvider || available.includes(provider)
    )
  }

  return available
}

function isTaskProviderAvailable(
  provider: DesktopTaskProvider,
  availability: TaskProviderAvailability
): boolean {
  if (provider === 'github') {
    return true
  }
  if (provider === 'gitlab') {
    return availability.gitlabInstalled
  }
  // These sources own their first-time setup entry points.
  if (provider === 'jira' || provider === 'lark') {
    return true
  }
  return availability.linearConnected
}

export function resolveVisibleTaskProvider(
  preferred: DesktopTaskProvider | null | undefined,
  visibleProviders: readonly DesktopTaskProvider[]
): DesktopTaskProvider {
  if (preferred && visibleProviders.includes(preferred)) {
    return preferred
  }
  return visibleProviders[0] ?? 'github'
}
