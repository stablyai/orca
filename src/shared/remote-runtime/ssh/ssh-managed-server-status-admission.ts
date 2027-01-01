/** The managed-server status a retained SSH state carries, admitted field by field. */
import type {
  SshManagedServerLinkedProject,
  SshManagedServerNodeDownloadBlocked,
  SshManagedServerServingNote,
  SshManagedServerStatus,
  SshManagedServerUpdateNote
} from './ssh-types'
import {
  SSH_MANAGED_SERVER_PHASES,
  SSH_HOST_WRITE_BLOCKS,
  SSH_MANAGED_SERVER_RELAY_REASONS,
  SSH_MANAGED_SERVER_UPDATE_STATES
} from './ssh-types'
import {
  isSshRetainedIdentifier,
  SSH_CONNECTION_ERROR_MAX_UTF8_BYTES,
  SSH_RETAINED_IDENTIFIER_MAX_UTF8_BYTES
} from './ssh-retained-payload-limits'
import { clampUtf8TextPrefix } from '../../text/utf8-byte-limits'
import { isNodeDistMirrorAttempt } from '../../node-runtime/node-dist-mirror'
import { isNonNegativeSafeInteger } from '../../validation/non-negative-safe-integer'

type StatusOf<K extends SshManagedServerStatus['kind']> = Extract<
  SshManagedServerStatus,
  { kind: K }
>

/** One entry per optional field, so a new field without one fails the typecheck, not the window. */
type FieldAdmissions<T> = {
  [K in keyof T as undefined extends T[K] ? K : never]-?: (value: unknown) => T[K]
}

const admitTrue = (value: unknown): true | undefined => (value === true ? true : undefined)

const admitCount = (value: unknown): number | undefined =>
  isNonNegativeSafeInteger(value) ? value : undefined

const admitDetail = (value: unknown): string | undefined =>
  typeof value === 'string' && value
    ? clampUtf8TextPrefix(value, SSH_CONNECTION_ERROR_MAX_UTF8_BYTES)
    : undefined

const MANAGED_FIELDS: FieldAdmissions<StatusOf<'managed'>> = {
  update: admitUpdateNote,
  serving: admitServingNote,
  linked: admitLinkedProjects,
  automationsLeftDisabled: admitAutomationIds,
  unsavedEditsAfterRestart: admitTrue,
  // Not passed on: nearly every macOS 15+ host would warn from its first reconnect until a restart.
  launchSessionEnded: () => undefined
}

const RELAY_FIELDS: FieldAdmissions<StatusOf<'relay'>> = {
  detail: admitDetail,
  code: (value) => (isSshRetainedIdentifier(value) ? value : undefined),
  terminals: admitCount,
  terminalsElsewhere: admitTrue,
  canLeaveBehind: admitTrue,
  held: admitTrue,
  contactLost: admitTrue,
  nodeDownloadBlocked: admitNodeDownloadBlocked,
  bridged: admitTrue
}

function admitFields<T extends object>(
  value: object,
  admissions: { [K in keyof T]-?: (value: unknown) => T[K] }
): Partial<T> {
  const admitted: Partial<T> = {}
  for (const key in admissions) {
    const field = admissions[key](Reflect.get(value, key))
    if (field !== undefined) {
      admitted[key] = field
    }
  }
  return admitted
}

// Drop an unknown kind alone so newer-host fields do not discard the whole retained state.
export function admitSshManagedServerStatus(value: unknown): {
  managedServer?: SshManagedServerStatus
} {
  if (!value || typeof value !== 'object' || !('kind' in value)) {
    return {}
  }
  if (value.kind === 'managed' && 'environmentId' in value) {
    const { environmentId } = value
    return isSshRetainedIdentifier(environmentId)
      ? { managedServer: { kind: 'managed', environmentId, ...admitFields(value, MANAGED_FIELDS) } }
      : {}
  }
  if (value.kind === 'setting-up' && 'phase' in value) {
    const phase = SSH_MANAGED_SERVER_PHASES.find((entry) => entry === value.phase)
    return phase ? { managedServer: { kind: 'setting-up', phase } } : {}
  }
  if (value.kind !== 'relay' || !('reason' in value)) {
    return {}
  }
  const reason = SSH_MANAGED_SERVER_RELAY_REASONS.find((entry) => entry === value.reason)
  return reason
    ? { managedServer: { kind: 'relay', reason, ...admitFields(value, RELAY_FIELDS) } }
    : {}
}

// Unknown mirror state degrades only its note to the plain retry line.
function admitNodeDownloadBlocked(value: unknown): SshManagedServerNodeDownloadBlocked | undefined {
  return value &&
    typeof value === 'object' &&
    'mirror' in value &&
    isNodeDistMirrorAttempt(value.mirror)
    ? {
        mirror: value.mirror,
        ...('hostDownloadSkipped' in value && value.hostDownloadSkipped === true
          ? { hostDownloadSkipped: true as const }
          : {})
      }
    : undefined
}

function admitServingNote(value: unknown): SshManagedServerServingNote | undefined {
  const hostWrites = SSH_HOST_WRITE_BLOCKS.find(
    (block) =>
      value && typeof value === 'object' && 'hostWrites' in value && value.hostWrites === block
  )
  return value &&
    typeof value === 'object' &&
    'state' in value &&
    value.state === 'unverifiable' &&
    'detail' in value &&
    typeof value.detail === 'string'
    ? {
        state: 'unverifiable',
        detail: clampUtf8TextPrefix(value.detail, SSH_CONNECTION_ERROR_MAX_UTF8_BYTES),
        ...('programMissing' in value && value.programMissing === true
          ? { programMissing: true as const }
          : {}),
        ...(hostWrites ? { hostWrites } : {}),
        ...('notStarted' in value && value.notStarted === true ? { notStarted: true as const } : {})
      }
    : undefined
}

const SSH_MANAGED_SERVER_LINKED_MAX_ENTRIES = 64
const SSH_MANAGED_SERVER_AUTOMATION_IDS_MAX_ENTRIES = 1024

function admitAutomationIds(value: unknown): string[] | undefined {
  const ids = Array.isArray(value)
    ? value
        .slice(0, SSH_MANAGED_SERVER_AUTOMATION_IDS_MAX_ENTRIES)
        .filter((id): id is string => isSshRetainedIdentifier(id))
    : []
  return ids.length > 0 ? ids : undefined
}

function admitLinkedProjects(value: unknown): SshManagedServerLinkedProject[] | undefined {
  if (!Array.isArray(value)) {
    return undefined
  }
  const linked = value
    .slice(0, SSH_MANAGED_SERVER_LINKED_MAX_ENTRIES)
    .flatMap((entry: unknown): SshManagedServerLinkedProject[] =>
      entry &&
      typeof entry === 'object' &&
      'path' in entry &&
      typeof entry.path === 'string' &&
      entry.path &&
      'automations' in entry &&
      isNonNegativeSafeInteger(entry.automations)
        ? [
            {
              path: clampUtf8TextPrefix(entry.path, SSH_RETAINED_IDENTIFIER_MAX_UTF8_BYTES),
              automations: entry.automations
            }
          ]
        : []
    )
  return linked.length > 0 ? linked : undefined
}

// Unknown update notes must not hide managed-host identity.
function admitUpdateNote(value: unknown): SshManagedServerUpdateNote | undefined {
  if (!value || typeof value !== 'object' || !('state' in value)) {
    return undefined
  }
  const state = SSH_MANAGED_SERVER_UPDATE_STATES.find((entry) => entry === value.state)
  const detail = admitDetail('detail' in value ? value.detail : undefined)
  return state ? { state, ...(detail ? { detail } : {}) } : undefined
}
