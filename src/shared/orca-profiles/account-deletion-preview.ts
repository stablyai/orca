import { isPlainRecord } from '../validation/plain-record'
import type {
  AccountDeletionBlockerReason,
  AccountDeletionPreview,
  AccountDeletionTeamBlocker
} from './account-deletion'

function assertNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== 'string') {
    throw new Error(`invalid_account_deletion_${field}`)
  }
  const trimmed = value.trim()
  if (!trimmed) {
    throw new Error(`invalid_account_deletion_${field}`)
  }
  return trimmed
}

function normalizeBlockerReason(
  value: unknown,
  blocked: boolean
): AccountDeletionBlockerReason | null {
  if (value === 'team' || value === 'catch_all') {
    return value
  }
  if (value === null || value === undefined) {
    return blocked ? 'catch_all' : null
  }
  return 'catch_all'
}

function normalizeTeamBlocker(value: unknown): AccountDeletionTeamBlocker | null {
  if (!isPlainRecord(value)) {
    return null
  }
  if (value.name !== null && value.name !== undefined && typeof value.name !== 'string') {
    return null
  }
  const trimmedName = typeof value.name === 'string' ? value.name.trim() : ''
  return {
    name: trimmedName || null,
    role: value.role === 'owner' ? 'owner' : 'member'
  }
}

export function normalizeAccountDeletionPreview(value: unknown): AccountDeletionPreview {
  if (!isPlainRecord(value)) {
    throw new Error('invalid_account_deletion_preview')
  }
  const email = assertNonEmptyString(value.email, 'email')
  if (typeof value.blocked !== 'boolean') {
    throw new Error('invalid_account_deletion_blocked')
  }
  const teams = Array.isArray(value.teams)
    ? value.teams
        .map(normalizeTeamBlocker)
        .filter((team): team is AccountDeletionTeamBlocker => team !== null)
    : []
  const hasBlockerReason = value.blockerReason !== null && value.blockerReason !== undefined
  // Any returned team or blocker reason blocks self-serve deletion even if blocked=false.
  const blocked = value.blocked || teams.length > 0 || hasBlockerReason
  const blockerReason =
    teams.length > 0 ? 'team' : normalizeBlockerReason(value.blockerReason, blocked)
  return {
    email,
    blocked,
    blockerReason,
    teams
  }
}
