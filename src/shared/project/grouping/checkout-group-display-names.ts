import { isSafeDisplayText } from '../../text/display-text-safety'

export const CHECKOUT_GROUP_NAME_MAX_LENGTH = 120

export type CheckoutGroupDisplayNameUpdate = { projectId: string; displayName: string }

type DisplayNames = Readonly<Record<string, string>> | null | undefined

// Only canonical project keys belong in preferences, never a clone URL with credentials.
export function isCheckoutGroupProjectId(projectId: string): boolean {
  return (
    typeof projectId === 'string' &&
    /^(?:github|git):[^/@?#\\\s]+\/[^?#\\]+$/u.test(projectId) &&
    !projectId.includes('//') &&
    isSafeDisplayText(projectId)
  )
}

function normalizeName(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined
  }
  const name = value.trim()
  return name.length <= CHECKOUT_GROUP_NAME_MAX_LENGTH && isSafeDisplayText(name) ? name : undefined
}

export function getCheckoutGroupDisplayName(
  names: DisplayNames,
  projectId: string
): string | undefined {
  return names && Object.hasOwn(names, projectId) && isCheckoutGroupProjectId(projectId)
    ? normalizeName(names[projectId]) || undefined
    : undefined
}

export function withCheckoutGroupDisplayName(
  names: DisplayNames,
  update: CheckoutGroupDisplayNameUpdate
): Record<string, string> | null {
  const name = normalizeName(update?.displayName)
  if (name === undefined || !isCheckoutGroupProjectId(update.projectId)) {
    throw new Error('Invalid checkout group name or project id')
  }
  const { projectId } = update
  const current: Readonly<Record<string, string>> =
    names && typeof names === 'object' && !Array.isArray(names) ? names : {}
  if (name ? current[projectId] === name : !Object.hasOwn(current, projectId)) {
    return null
  }
  const next = { ...current }
  if (name) {
    next[projectId] = name
  } else {
    delete next[projectId]
  }
  return next
}
