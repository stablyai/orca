import { join } from 'node:path'

export const ORCAD_REMOTE_DIRNAME = '.orca-remote'
export const ORCAD_PENDING_ACTIVATION_FILENAME = 'orcad-pending-activation.json'
export const ORCAD_UPDATE_NOTICE_FILENAME = 'orcad-update-notice.json'
export const ORCAD_SUPERVISOR_READY_MESSAGE_TYPE = 'orca:orcad-serve-ready' as const
export const ORCAD_UPDATE_RELEASE_BASE_URL_TEST_ENV = 'ORCA_TEST_ORCAD_UPDATE_RELEASE_BASE_URL'
export const ORCAD_ACTIVATION_READINESS_TIMEOUT_TEST_ENV =
  'ORCA_TEST_ORCAD_ACTIVATION_READINESS_TIMEOUT_MS'

/** Stable core slot files checked for cross-version verified-tarball completeness. */
export const ORCAD_TARBALL_CORE_ARTIFACTS: readonly string[] = [
  'orcad.js',
  'orcad-server.js',
  'out/cli/index.js',
  'out/package.json',
  'daemon-entry.js',
  '.version',
  '.runtime-node'
]

export type OrcadServerTarballVersionInfo = {
  appVersion: string
  orcadVersion: string
  nodeVersion: string
  target: string
}

export type OrcadPendingActivationIntent = {
  schemaVersion: 1
  candidateVersion: string
  candidateAppVersion: string
  buildHash: string
  fromVersion: string
  requestedAt: string
  incumbentPid: number
}

export type OrcadUpdateFailureNotice = {
  schemaVersion: 1
  failurePhase: 'install'
  targetVersion: string
  message: string
  failedAt: string
}

export function orcadPendingActivationPath(userDataPath: string): string {
  return join(userDataPath, ORCAD_REMOTE_DIRNAME, ORCAD_PENDING_ACTIVATION_FILENAME)
}

export function orcadUpdateNoticePath(userDataPath: string): string {
  return join(userDataPath, ORCAD_REMOTE_DIRNAME, ORCAD_UPDATE_NOTICE_FILENAME)
}

export function parseOrcadServerTarballVersionFile(
  raw: string
): OrcadServerTarballVersionInfo | null {
  const fields = new Map<string, string>()
  for (const line of raw.split(/\r?\n/u)) {
    const trimmed = line.trim()
    if (!trimmed) {
      continue
    }
    const space = trimmed.indexOf(' ')
    if (space <= 0) {
      continue
    }
    const key = trimmed.slice(0, space).trim()
    const value = trimmed.slice(space + 1).trim()
    if (key && value) {
      fields.set(key, value)
    }
  }
  const appVersion = fields.get('orca')
  const orcadVersion = fields.get('orcad')
  const nodeVersion = fields.get('node')
  const target = fields.get('target')
  if (!appVersion || !orcadVersion || !nodeVersion || !target) {
    return null
  }
  return { appVersion, orcadVersion, nodeVersion, target }
}

function recordField(value: object, key: string): unknown {
  return Object.hasOwn(value, key) ? Reflect.get(value, key) : undefined
}

export function parseOrcadPendingActivationIntent(
  raw: string
): OrcadPendingActivationIntent | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object') {
    return null
  }
  const schemaVersion = recordField(parsed, 'schemaVersion')
  const candidateVersion = recordField(parsed, 'candidateVersion')
  const candidateAppVersion = recordField(parsed, 'candidateAppVersion')
  const buildHash = recordField(parsed, 'buildHash')
  const fromVersion = recordField(parsed, 'fromVersion')
  const requestedAt = recordField(parsed, 'requestedAt')
  const incumbentPid = recordField(parsed, 'incumbentPid')
  if (
    schemaVersion !== 1 ||
    typeof candidateVersion !== 'string' ||
    !/^\d+\.\d+\.\d+\+[a-f0-9]{12}$/.test(candidateVersion) ||
    typeof candidateAppVersion !== 'string' ||
    candidateAppVersion.length === 0 ||
    typeof buildHash !== 'string' ||
    !/^[a-f0-9]{16}$/.test(buildHash) ||
    typeof fromVersion !== 'string' ||
    fromVersion.length === 0 ||
    typeof requestedAt !== 'string' ||
    requestedAt.length === 0 ||
    typeof incumbentPid !== 'number' ||
    !Number.isSafeInteger(incumbentPid) ||
    incumbentPid <= 0
  ) {
    return null
  }
  return {
    schemaVersion: 1,
    candidateVersion,
    candidateAppVersion,
    buildHash,
    fromVersion,
    requestedAt,
    incumbentPid
  }
}

export function parseOrcadUpdateFailureNotice(raw: string): OrcadUpdateFailureNotice | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object') {
    return null
  }
  const schemaVersion = recordField(parsed, 'schemaVersion')
  const failurePhase = recordField(parsed, 'failurePhase')
  const targetVersion = recordField(parsed, 'targetVersion')
  const message = recordField(parsed, 'message')
  const failedAt = recordField(parsed, 'failedAt')
  if (
    schemaVersion !== 1 ||
    failurePhase !== 'install' ||
    typeof targetVersion !== 'string' ||
    targetVersion.length === 0 ||
    typeof message !== 'string' ||
    message.length === 0 ||
    typeof failedAt !== 'string' ||
    failedAt.length === 0
  ) {
    return null
  }
  return {
    schemaVersion: 1,
    failurePhase: 'install',
    targetVersion,
    message,
    failedAt
  }
}
