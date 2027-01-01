import {
  defaultAiVaultSortDirection,
  type AiVaultSession,
  type AiVaultSort,
  type AiVaultSortDirection
} from '../contracts/ai-vault-types'
import { compareNaturalLocaleText } from '../../i18n/locale-text-collators'

/** Orders loaded sessions by `sort` in `direction` (the sort's natural one by default). Equal names
 *  fall back to newest updated; full ties keep their loaded order (the sort is stable). */
export function sortAiVaultSessions(
  sessions: readonly AiVaultSession[],
  sort: AiVaultSort,
  direction: AiVaultSortDirection = defaultAiVaultSortDirection(sort),
  nameOf?: (session: AiVaultSession) => string
): AiVaultSession[] {
  const sign = direction === 'asc' ? 1 : -1
  return sessions
    .map((session) => sessionSortKey(session, sort, nameOf))
    .sort((left, right) =>
      sort === 'name'
        ? compareNamesMissingLast(left.name, right.name, sign) ||
          compareTimesInvalidLast(left.time, right.time, -1)
        : compareTimesInvalidLast(left.time, right.time, sign)
    )
    .map(({ session }) => session)
}

type SessionSortKey = { session: AiVaultSession; time: number; name: string | null }

// Keys are computed once per session, not per comparison.
function sessionSortKey(
  session: AiVaultSession,
  sort: AiVaultSort,
  nameOf?: (session: AiVaultSession) => string
): SessionSortKey {
  const value = sort === 'created' ? session.createdAt : session.updatedAt
  const time = Date.parse(value ?? session.modifiedAt)
  return {
    session,
    time: Number.isNaN(time) ? Date.parse(session.modifiedAt) : time,
    name: sort === 'name' ? (nameOf?.(session) ?? session.title).trim() || null : null
  }
}

// Missing values stay last in both directions, so reversing never floats them to the top.
function compareTimesInvalidLast(left: number, right: number, sign: 1 | -1): number {
  const leftValid = Number.isFinite(left)
  const rightValid = Number.isFinite(right)
  if (leftValid && rightValid) {
    return sign * (left - right)
  }
  return leftValid === rightValid ? 0 : leftValid ? -1 : 1
}

function compareNamesMissingLast(left: string | null, right: string | null, sign: 1 | -1): number {
  if (left !== null && right !== null) {
    return sign * compareNaturalLocaleText(left, right)
  }
  return left === right ? 0 : left === null ? 1 : -1
}
