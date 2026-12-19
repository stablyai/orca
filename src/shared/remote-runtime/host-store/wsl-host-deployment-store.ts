import { noteEnvironmentStoreWrite } from './runtime-environment-store-write-generation'
import { join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { writeSecureJsonFileWithinLimit } from '../../secure-storage/bounded-secure-json-file'
import {
  readEnvironmentRegistryFile,
  invalidateEnvironmentStoreObservation
} from './runtime-environment-store-observation'
import { warnUnreadableEnvironmentState } from './runtime-environment-store-records'
import {
  getPreferredLoopbackRuntimePort,
  getPreferredPairingOffer,
  KnownRuntimeEnvironmentSchema,
  type KnownRuntimeEnvironment
} from '../host-catalog/runtime-environments'
import { OrcadWslDeploymentLinkSchema } from '../host-catalog/wsl-host-deployment-link'

// Isolate WSL records so older builds cannot reject the entire pairing store.
const WSL_HOST_DEPLOYMENTS_FILE = 'orca-wsl-host-deployments.json'
export const MAX_WSL_HOST_DEPLOYMENTS_FILE_BYTES = 256 * 1024

/** A managed orcad in a WSL distro. The environment's name is its label; runtime state lives elsewhere. */
/** A Remove that could not prove the host's server stopped (E11); the host stays until one does. */
export const WslHostPendingStopSchema = lazyZodSchema(() =>
  z.object({
    since: z.number().finite(),
    reason: z.string().max(4_096),
    /** `reason`'s WSL_HOST_STATUS_DETAIL_COPY code; older builds drop it and show `reason`. */
    reasonCode: z.string().max(128).optional(),
    reasonParams: z.record(z.string(), z.union([z.string().max(4_096), z.number()])).optional(),
    verdict: z.enum(['live', 'unverifiable'])
  })
)

export type WslHostPendingStop = z.infer<typeof WslHostPendingStopSchema>

// Never a leading `-`, so wsl.exe can't read it as a flag.
export const WslLinuxUserNameSchema = lazyZodSchema(() =>
  z
    .string()
    .max(64)
    .regex(/^[A-Za-z0-9_][A-Za-z0-9_.-]*\$?$/)
)

/** A launch-reported account name, or undefined when it isn't one a record can pin. */
export function pinnableWslLinuxUser(name: string | null | undefined): string | undefined {
  const parsed = WslLinuxUserNameSchema.safeParse(name)
  return parsed.success ? parsed.data : undefined
}

export const WslHostDeploymentRecordSchema = lazyZodSchema(() =>
  OrcadWslDeploymentLinkSchema.extend({
    environmentId: z.string().min(1),
    createdAt: z.number().finite(),
    /**
     * The paired orcad's host key, so a stale record cannot claim a server re-paired under the same
     * id and bridge port. Optional: records written before it are bound by port only until refreshed.
     */
    pairingPublicKeyB64: z.string().min(1).optional(),
    /** The key a refresh replaced, accepted until the pairing write that follows it lands. */
    previousPairingPublicKeyB64: z.string().min(1).optional(),
    /** orcad's pinned Linux account (`wsl -u`); older records are pinned on their next verified connect. */
    linuxUser: WslLinuxUserNameSchema.optional(),
    pendingStop: WslHostPendingStopSchema.optional(),
    /**
     * #49559: false opts this host out of connecting at launch; absent means on, so only false is
     * stored. Older builds strip the key (non-strict object) rather than reject the record.
     */
    connectOnLaunch: z.boolean().optional()
  })
)

export type WslHostDeploymentRecord = z.infer<typeof WslHostDeploymentRecordSchema>

// Records stay opaque so one bad or newer-kind record cannot hide the rest.
const EnvelopeSchema = lazyZodSchema(() =>
  z.object({
    version: z.literal(1),
    deployments: z.array(z.unknown())
  })
)

type StoredRecord = {
  environmentId: string | undefined
  raw: unknown
  deployment: WslHostDeploymentRecord | undefined
}

export type WslHostDeployments = {
  deployments: WslHostDeploymentRecord[]
  /** Environment ids whose record this build cannot read; those environments must not be used. */
  unreadableEnvironmentIds: Set<string>
  /** The whole file is unreadable (corrupt, or a newer envelope): any server that could be a WSL host is. */
  fileUnreadable?: boolean
}

export class WslHostDeploymentStoreInvalidError extends Error {
  constructor(path: string, environmentId?: string) {
    super(
      environmentId === undefined
        ? `Could not read Quibo WSL host deployments at ${path}; the file is invalid.`
        : `Could not read the Quibo WSL host deployment for ${environmentId} at ${path}; it may need a newer version of Quibo.`
    )
    this.name = 'WslHostDeploymentStoreInvalidError'
  }
}

export function getWslHostDeploymentStorePath(userDataPath: string): string {
  return join(userDataPath, WSL_HOST_DEPLOYMENTS_FILE)
}

function recordEnvironmentId(raw: unknown): string | undefined {
  if (typeof raw !== 'object' || raw === null || !('environmentId' in raw)) {
    return undefined
  }
  return typeof raw.environmentId === 'string' && raw.environmentId.length > 0
    ? raw.environmentId
    : undefined
}

function readStoredRecords(userDataPath: string): StoredRecord[] {
  const path = getWslHostDeploymentStorePath(userDataPath)
  let text: string
  try {
    const read = readEnvironmentRegistryFile(path, MAX_WSL_HOST_DEPLOYMENTS_FILE_BYTES)
    if (!read) {
      return []
    }
    text = read.buffer.toString('utf8')
  } catch {
    throw new WslHostDeploymentStoreInvalidError(path)
  }
  return parseStoredRecordsText(path, text)
}

function parseStoredRecordsText(path: string, text: string): StoredRecord[] {
  let raws: unknown[]
  try {
    raws = EnvelopeSchema.parse(JSON.parse(text)).deployments
  } catch {
    throw new WslHostDeploymentStoreInvalidError(path)
  }
  const records = raws.map((raw): StoredRecord => {
    const parsed = WslHostDeploymentRecordSchema.safeParse(raw)
    return {
      environmentId: recordEnvironmentId(raw),
      raw,
      deployment: parsed.success ? parsed.data : undefined
    }
  })
  // Why: two records for one environment leave no single owner to trust.
  const seen = new Map<string, number>()
  for (const { environmentId } of records) {
    if (environmentId !== undefined) {
      seen.set(environmentId, (seen.get(environmentId) ?? 0) + 1)
    }
  }
  return records.map((record) =>
    record.environmentId !== undefined && (seen.get(record.environmentId) ?? 0) > 1
      ? { ...record, deployment: undefined }
      : record
  )
}

/** Throws WslHostDeploymentStoreInvalidError when the file itself is unreadable. */
export function readWslHostDeployments(userDataPath: string): WslHostDeployments {
  return deploymentsFromRecords(readStoredRecords(userDataPath))
}

/** Parses bytes already read from `path`; throws WslHostDeploymentStoreInvalidError like a failed read. */
export function parseWslHostDeploymentsText(path: string, text: string): WslHostDeployments {
  return deploymentsFromRecords(parseStoredRecordsText(path, text))
}

function deploymentsFromRecords(records: StoredRecord[]): WslHostDeployments {
  const result: WslHostDeployments = { deployments: [], unreadableEnvironmentIds: new Set() }
  for (const record of records) {
    if (record.deployment) {
      result.deployments.push(record.deployment)
    } else if (record.environmentId !== undefined) {
      result.unreadableEnvironmentIds.add(record.environmentId)
    }
  }
  return result
}

/** Replace/remove one record while preserving every other record and unknown field verbatim in place. */
export function writeWslHostDeployment(
  userDataPath: string,
  environmentId: string,
  deployment: WslHostDeploymentRecord | null
): void {
  const path = getWslHostDeploymentStorePath(userDataPath)
  const next = deployment ? WslHostDeploymentRecordSchema.parse(deployment) : null
  if (next && next.environmentId !== environmentId) {
    throw new Error('A WSL host deployment must be written under its own environment id.')
  }
  const records = readStoredRecords(userDataPath)
  if (records.some((record) => record.environmentId === environmentId && !record.deployment)) {
    throw new WslHostDeploymentStoreInvalidError(path, environmentId)
  }
  const raws = records.flatMap((record) =>
    record.environmentId !== environmentId ? [record.raw] : next ? [next] : []
  )
  if (next && !records.some((record) => record.environmentId === environmentId)) {
    raws.push(next)
  }
  invalidateEnvironmentStoreObservation(getWslHostDeploymentStorePath(userDataPath))
  writeSecureJsonFileWithinLimit(
    path,
    { version: 1, deployments: raws },
    MAX_WSL_HOST_DEPLOYMENTS_FILE_BYTES,
    { durable: true, onPublished: noteEnvironmentStoreWrite }
  )
}

export function hasNonWslOwner(environment: KnownRuntimeEnvironment): boolean {
  return Boolean(
    environment.orcadDeployment ||
    environment.sshAccess ||
    environment.pendingSshAccessOperation ||
    environment.connectionDependency
  )
}

/** Overlay WSL links and hide unreadable records’ environments. Ignore stale links that conflict with SSH state or pairing. */
export function overlayWslHostDeployments(
  environments: readonly KnownRuntimeEnvironment[],
  { deployments, unreadableEnvironmentIds, fileUnreadable = false }: WslHostDeployments
): KnownRuntimeEnvironment[] {
  const byEnvironmentId = new Map(deployments.map((record) => [record.environmentId, record]))
  // Only a loopback pairing with no SSH link can be a WSL host; an unreadable record hides no other.
  const hidden = environments.filter(
    (environment) =>
      (fileUnreadable || unreadableEnvironmentIds.has(environment.id)) &&
      !hasNonWslOwner(environment) &&
      getPreferredLoopbackRuntimePort(environment) !== null
  )
  const hiddenIds = new Set(hidden.map((environment) => environment.id))
  if (hidden.length > 0) {
    warnUnreadableEnvironmentState(
      `Hiding ${hidden.length} server(s) whose WSL deployment cannot be read (ids: ${hidden.map((environment) => environment.id).join(', ')}); they may need a newer version of Quibo.`
    )
  }
  return environments
    .filter((environment) => !hiddenIds.has(environment.id))
    .map((environment) => {
      const record = byEnvironmentId.get(environment.id)
      if (!record) {
        return environment
      }
      const {
        environmentId: _environmentId,
        createdAt: _createdAt,
        pendingStop: _pendingStop,
        connectOnLaunch: _connectOnLaunch,
        pairingPublicKeyB64,
        previousPairingPublicKeyB64,
        ...link
      } = record
      const pairingKey = getPreferredPairingOffer(environment).publicKeyB64
      if (
        pairingPublicKeyB64 !== undefined &&
        pairingKey !== pairingPublicKeyB64 &&
        pairingKey !== previousPairingPublicKeyB64
      ) {
        warnUnreadableEnvironmentState(
          `Ignoring the WSL deployment for server ${environment.id}; it was written for a different pairing.`
        )
        return environment
      }
      const overlaid = hasNonWslOwner(environment)
        ? null
        : KnownRuntimeEnvironmentSchema.safeParse({ ...environment, orcadDeployment: link })
      if (!overlaid?.success) {
        warnUnreadableEnvironmentState(
          `Ignoring the WSL deployment for server ${environment.id}; it conflicts with the server's pairing or SSH link.`
        )
        return environment
      }
      return overlaid.data
    })
}
