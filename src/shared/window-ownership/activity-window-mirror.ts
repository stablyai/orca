import { isPlainRecord } from '../validation/plain-record'

export const ACTIVITY_MIRROR_FIELDS = [
  'tabsByWorktree',
  'unifiedTabsByWorktree',
  'ptyIdsByTabId',
  'runtimeAgentOrchestrationByPaneKey',
  'remoteAgentOrchestrationByHost',
  'migrationUnsupportedByPtyId',
  'heldStatuses',
  'sharedStatuses'
] as const

export type ActivityMirrorField = (typeof ACTIVITY_MIRROR_FIELDS)[number]

export type ActivityMirrorChange = readonly [
  field: ActivityMirrorField,
  key: string,
  value: unknown
]

export type ActivityMirrorUpdate = { full: boolean; changes: ActivityMirrorChange[] }

export type ActivityMirrorFrame = ActivityMirrorUpdate & { windowKey: string }

export type ActivityMirrorRequest = { sharedStatuses: boolean }

const UNSAFE_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype'])

function isActivityMirrorField(value: unknown): value is ActivityMirrorField {
  return ACTIVITY_MIRROR_FIELDS.some((field) => field === value)
}

export function parseActivityMirrorUpdate(raw: unknown): ActivityMirrorUpdate | null {
  if (!isPlainRecord(raw) || typeof raw.full !== 'boolean' || !Array.isArray(raw.changes)) {
    return null
  }
  const changes: ActivityMirrorChange[] = []
  for (const change of raw.changes) {
    if (!Array.isArray(change) || change.length !== 3) {
      return null
    }
    const [field, key, value] = change
    if (!isActivityMirrorField(field) || typeof key !== 'string' || UNSAFE_KEYS.has(key)) {
      return null
    }
    changes.push([field, key, value])
  }
  return { full: raw.full, changes }
}
