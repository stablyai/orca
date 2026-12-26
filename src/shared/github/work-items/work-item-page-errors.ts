import type { ClassifiedError } from '../../errors/classified-error'
import { GITHUB_SEARCH_RESULT_WINDOW_ERROR_PATTERN } from './work-items-query-bounds'

/** True when retrying could give more rows; a repository the account can't see has none to give. */
export function isWorkItemPageIncomplete(errors: unknown): boolean {
  return getWorkItemPageErrorTypes(errors).length > 0
}

/** Errors that hide rows; an issues-side `not_found` is a settled answer, not one of them. */
export function getWorkItemPageErrorTypes(errors: unknown): ClassifiedError['type'][] {
  if (errors === undefined || errors === null) {
    return []
  }
  if (typeof errors !== 'object') {
    return ['unknown']
  }
  const sources = [
    ['issues', 'issues' in errors ? errors.issues : undefined],
    ['prs', 'prs' in errors ? errors.prs : undefined]
  ] as const
  return sources.flatMap(([source, error]): ClassifiedError['type'][] => {
    if (error === undefined || error === null) {
      return []
    }
    if (typeof error !== 'object' || !('type' in error)) {
      return ['unknown']
    }
    switch (error.type) {
      case 'validation_error':
        // Only issue search's 1000-result window proves a page limit.
        return [
          source === 'issues' &&
          'message' in error &&
          typeof error.message === 'string' &&
          GITHUB_SEARCH_RESULT_WINDOW_ERROR_PATTERN.test(error.message)
            ? 'validation_error'
            : 'unknown'
        ]
      case 'not_found':
        return source === 'issues' ? [] : [error.type]
      case 'permission_denied':
      case 'issues_disabled':
      case 'rate_limited':
      case 'network_error':
        return [error.type]
      default:
        return ['unknown']
    }
  })
}
