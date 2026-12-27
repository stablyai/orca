/** Files the standalone server and its `orca serve --supervise` parent exchange across a cutover. */
import { join } from 'node:path'
import type { OrcadHealth } from '../orcad-distribution/orcad-health-types'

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

/** Version-stable slot files for standalone Bun server tarballs (zero pinned Node). */
export const ORCAD_STANDALONE_TARBALL_CORE_ARTIFACTS: readonly string[] = [
  'orcad',
  'bin/orca-terminal-host',
  'bin/orca-sidecar',
  'bin/journal-file-lock',
  'out/cli/index.js',
  'out/package.json',
  'daemon-entry.js',
  '.version',
  '.build-hash'
]

type OrcadServerTarballIdentity = { appVersion: string; orcadVersion: string; target: string }

export type OrcadServerTarballManifest =
  | (OrcadServerTarballIdentity & { runtime: 'node'; nodeVersion: string })
  | (OrcadServerTarballIdentity & {
      runtime: 'standalone-bun'
      /** The Bun version compiled in, and the Node build of the same release packed beside it. */
      bunVersion?: string
      fallback?: { orcadVersion: string; nodeVersion: string }
    })

export type OrcadPendingActivationIntent = {
  schemaVersion: 1
  candidateVersion: string
  candidateAppVersion: string
  buildHash: string
  fromVersion: string
  requestedAt: string
  incumbentPid: number
}

/** Left by the supervisor for whichever server runs next, so a client waiting on `targetVersion` learns it failed. */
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
  if (runtime !== 'standalone-bun' || nodeVersion !== undefined) {
    return null
  }
  const bunVersion = fields.get('bun')
  const fallbackOrcad = fields.get('fallback-orcad')
  const fallbackNode = fields.get('fallback-node')
  return {
    runtime,
    appVersion,
    orcadVersion,
    target,
    ...(bunVersion ? { bunVersion } : {}),
    ...(fallbackOrcad && fallbackNode
      ? { fallback: { orcadVersion: fallbackOrcad, nodeVersion: fallbackNode } }
      : {})
  }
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

/** Which update a failure notice is about and when it failed; null when it can't be read. */
export function parseOrcadUpdateFailureNotice(
  raw: string
): Pick<OrcadUpdateFailureNotice, 'targetVersion' | 'failedAt'> | null {
  const fields = parseRecord(raw)
  const targetVersion = fields && text(fields, 'targetVersion')
  const failedAt = fields && text(fields, 'failedAt')
  return targetVersion && failedAt ? { targetVersion, failedAt } : null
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

/** Set on a foreground server child whose supervisor holds its IPC channel: losing it stops the child. */
export const ORCA_SERVE_SUPERVISOR_IPC_ENV = 'ORCA_SERVE_SUPERVISOR_IPC'
/** Names the cutover a candidate belongs to; it serves nothing until that cutover commits. */
export const ORCA_SERVE_CANDIDATE_TXN_ENV = 'ORCA_SERVE_CANDIDATE_TXN'
export const ORCAD_SUPERVISOR_IPC_VERSION = '1'
const SUPERVISOR_MESSAGE_TYPE = 'orca:serve-supervisor'

/** What this build's preflight declares about itself as an update candidate. */
export const ORCAD_CANDIDATE_COMMIT_PROOF = {
  supervisorIpc: ORCAD_SUPERVISOR_IPC_VERSION,
  heldIngress: true
} as const

/** False for a build that would serve, or take agent work, before its cutover commits. */
export function orcadCandidateAwaitsCommit(
  proof: { supervisorIpc: string; heldIngress: boolean } | undefined
): boolean {
  return proof?.supervisorIpc === ORCAD_SUPERVISOR_IPC_VERSION && proof.heldIngress
}

/** What a bound candidate proves privately to its supervisor before any client can see it. */
export type OrcadCandidateBound = {
  pid: number
  runtimeId: string
  boundEndpoint: string | null
  health: OrcadHealth
}

/** `arm` lets the candidate take the profile, `bound` reports it, `commit` lets it serve. */
export type OrcadSupervisorMessage = { type: typeof SUPERVISOR_MESSAGE_TYPE; txn: string } & (
  | { kind: 'arm' | 'commit' }
  | { kind: 'bound'; bound: OrcadCandidateBound }
)

export function orcadSupervisorMessage(
  txn: string,
  body: { kind: 'arm' | 'commit' } | { kind: 'bound'; bound: OrcadCandidateBound }
): OrcadSupervisorMessage {
  return { type: SUPERVISOR_MESSAGE_TYPE, txn, ...body }
}

/** Null for anything not addressed to this cutover, so a stale or foreign message cannot advance it. */
export function parseOrcadSupervisorMessage(
  value: unknown,
  txn: string
): OrcadSupervisorMessage | null {
  if (typeof value !== 'object' || value === null) {
    return null
  }
  const fields = new Map<string, unknown>(Object.entries(value))
  if (fields.get('type') !== SUPERVISOR_MESSAGE_TYPE || fields.get('txn') !== txn) {
    return null
  }
  const kind = fields.get('kind')
  if (kind === 'arm' || kind === 'commit') {
    return orcadSupervisorMessage(txn, { kind })
  }
  const bound = fields.get('bound')
  if (kind !== 'bound' || typeof bound !== 'object' || bound === null) {
    return null
  }
  const {
    pid,
    runtimeId,
    boundEndpoint,
    health
  }: Partial<Record<keyof OrcadCandidateBound, unknown>> = bound
  if (
    typeof pid !== 'number' ||
    typeof runtimeId !== 'string' ||
    (boundEndpoint !== null && typeof boundEndpoint !== 'string') ||
    typeof health !== 'object' ||
    health === null
  ) {
    return null
  }
  return orcadSupervisorMessage(txn, {
    kind: 'bound',
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: evaluateOrcadActivation validates every health field it trusts before a commit.
    bound: { pid, runtimeId, boundEndpoint, health: health as OrcadHealth }
  })
}
