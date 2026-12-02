/** Files the standalone server and its `orca serve --supervise` parent exchange across a cutover. */
import { join } from 'node:path'

export const ORCAD_REMOTE_DIRNAME = '.orca-remote'
export const ORCAD_PENDING_ACTIVATION_FILENAME = 'orcad-pending-activation.json'
export const ORCAD_UPDATE_NOTICE_FILENAME = 'orcad-update-notice.json'

/** Version-stable slot files; a newer tarball's full manifest is unknown to an older supervisor. */
export const ORCAD_TARBALL_CORE_ARTIFACTS: readonly string[] = [
  'orcad.js',
  'orcad-server.js',
  'out/cli/index.js',
  'out/package.json',
  'daemon-entry.js',
  '.version',
  '.runtime-node'
]

type OrcadServerTarballIdentity = { appVersion: string; orcadVersion: string; target: string }

/** Standalone Bun carries no pinned Node, so it never takes the supervised update path. */
export type OrcadServerTarballManifest =
  | (OrcadServerTarballIdentity & { runtime: 'node'; nodeVersion: string })
  | (OrcadServerTarballIdentity & { runtime: 'standalone-bun' })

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

/** Parses the tarball's `VERSION` file; null means it is not one this build understands. */
export function parseOrcadServerTarballManifest(raw: string): OrcadServerTarballManifest | null {
  const fields = new Map<string, string>()
  for (const line of raw.split(/\r?\n/u)) {
    const match = /^(\S+)\s+(\S.*)$/u.exec(line.trim())
    if (match) {
      // A repeated key is ambiguous about which build this is.
      if (fields.has(match[1])) {
        return null
      }
      fields.set(match[1], match[2].trim())
    }
  }
  const appVersion = fields.get('orca')
  const orcadVersion = fields.get('orcad')
  const target = fields.get('target')
  const nodeVersion = fields.get('node')
  const runtime = fields.get('runtime')
  if (!appVersion || !orcadVersion || !target) {
    return null
  }
  if (runtime === undefined && nodeVersion) {
    return { runtime: 'node', appVersion, orcadVersion, target, nodeVersion }
  }
  return runtime === 'standalone-bun' && nodeVersion === undefined
    ? { runtime, appVersion, orcadVersion, target }
    : null
}

function parseRecord(raw: string): Map<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? new Map(Object.entries(parsed))
      : null
  } catch {
    return null
  }
}

function text(fields: Map<string, unknown>, key: string, pattern = /\S/u): string | null {
  const value = fields.get(key)
  return typeof value === 'string' && pattern.test(value) ? value : null
}

export function parseOrcadPendingActivationIntent(
  raw: string
): OrcadPendingActivationIntent | null {
  const fields = parseRecord(raw)
  if (!fields || fields.get('schemaVersion') !== 1) {
    return null
  }
  const candidateVersion = text(fields, 'candidateVersion', /^\d+\.\d+\.\d+\+[a-f0-9]{12}$/u)
  const candidateAppVersion = text(fields, 'candidateAppVersion')
  const buildHash = text(fields, 'buildHash', /^[a-f0-9]{16}$/u)
  const fromVersion = text(fields, 'fromVersion')
  const requestedAt = text(fields, 'requestedAt')
  const incumbentPid = fields.get('incumbentPid')
  if (
    !candidateVersion ||
    !candidateAppVersion ||
    !buildHash ||
    !fromVersion ||
    !requestedAt ||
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
  const fields = parseRecord(raw)
  if (!fields || fields.get('schemaVersion') !== 1 || fields.get('failurePhase') !== 'install') {
    return null
  }
  const targetVersion = text(fields, 'targetVersion')
  const message = text(fields, 'message')
  const failedAt = text(fields, 'failedAt')
  return targetVersion && message && failedAt
    ? { schemaVersion: 1, failurePhase: 'install', targetVersion, message, failedAt }
    : null
}
