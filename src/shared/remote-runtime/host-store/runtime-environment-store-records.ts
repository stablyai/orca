import { constants, copyFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { readEnvironmentRegistryFile } from './runtime-environment-store-observation'
import {
  PersistedRuntimeEnvironmentSchema,
  type PersistedRuntimeEnvironment
} from '../host-catalog/runtime-environments'
import { hardenExistingSecureFile } from '../../secure-storage/secure-file'
import { isBlankFileContent } from '../../file-content/blank-file-content'
import {
  remoteServerPairingFailureText,
  type RemoteServerPairingFailureCode,
  type RemoteServerPairingFailureFields
} from '../pairing/remote-server-pairing-failure-copy'

const ENVIRONMENTS_FILE = 'orca-environments.json'
export const MAX_RUNTIME_ENVIRONMENT_STORE_FILE_BYTES = 1024 * 1024

export type RuntimeEnvironmentStoreErrorCode = 'invalid_argument' | 'runtime_error'

export class RuntimeEnvironmentStoreError extends Error {
  readonly code: RuntimeEnvironmentStoreErrorCode
  /** Set when `message` comes from REMOTE_SERVER_PAIRING_FAILURE_COPY, so clients can translate it. */
  readonly pairingFailure?: RemoteServerPairingFailureFields

  constructor(
    code: RuntimeEnvironmentStoreErrorCode,
    message: string,
    pairingFailure?: RemoteServerPairingFailureFields
  ) {
    super(message)
    this.name = 'RuntimeEnvironmentStoreError'
    this.code = code
    if (pairingFailure) {
      this.pairingFailure = pairingFailure
    }
  }
}

/** Another process replaced the registry after this command read it, so it was not written. */
export class EnvironmentStoreConflictError extends RuntimeEnvironmentStoreError {
  constructor() {
    super('runtime_error', 'Another Orca process is changing the saved servers. Try again.')
  }
}

/** Rejects a name-matched record when the caller requires an exact saved environment ID. */
export function assertExactEnvironmentId<T extends { id: string }>(
  environment: T,
  selector: string
): T {
  if (environment.id !== selector) {
    throw new RuntimeEnvironmentStoreError('invalid_argument', `Unknown environment: ${selector}`)
  }
  return environment
}

/** An invalid-argument store error whose English message comes from the pairing failure table. */
export function remoteServerPairingStoreError(
  errorCode: RemoteServerPairingFailureCode,
  errorParams?: { name: string }
): RuntimeEnvironmentStoreError {
  return new RuntimeEnvironmentStoreError(
    'invalid_argument',
    remoteServerPairingFailureText(errorCode, errorParams),
    { errorCode, ...(errorParams ? { errorParams } : {}) }
  )
}

export function getEnvironmentStorePath(userDataPath: string): string {
  return join(userDataPath, ENVIRONMENTS_FILE)
}

// Records stay opaque so one bad or newer-format entry cannot hide the rest.
const StoreEnvelopeSchema = lazyZodSchema(() =>
  z.object({
    version: z.literal(1),
    environments: z.array(z.unknown())
  })
)

/** A record this build cannot read; it is rewritten verbatim so a newer build still finds it. */
export type UnreadableEnvironmentRecord = { id: string | undefined; raw: unknown }

export type EnvironmentStoreRecords = {
  environments: PersistedRuntimeEnvironment[]
  unreadable: UnreadableEnvironmentRecord[]
  /** Set only under recoverBlankStore: the file holds nothing but NUL/whitespace. */
  blankFile?: true
}

function recordId(raw: unknown): string | undefined {
  if (typeof raw !== 'object' || raw === null || !('id' in raw)) {
    return undefined
  }
  return typeof raw.id === 'string' && raw.id.length > 0 ? raw.id : undefined
}

function parseRecord(raw: unknown): PersistedRuntimeEnvironment | undefined {
  // Preserve future kind records unread: parsing as plain pairings would strip their type on rewrite.
  if (typeof raw === 'object' && raw !== null && 'kind' in raw) {
    return undefined
  }
  const parsed = PersistedRuntimeEnvironmentSchema.safeParse(raw)
  return parsed.success ? parsed.data : undefined
}

export type EnvironmentStoreRecordsReadOptions = {
  requireStoreFile?: boolean
  /**
   * A crash can publish the name over zeroed data (#18766), which holds no server; without this
   * no server could ever be saved again. Only save paths, which atomically replace the whole file,
   * may read it as empty: plain reads fail closed, since cleanup treats an empty list as removals.
   */
  recoverBlankStore?: boolean
}

/** The envelope must be valid; individual records that are not are set aside, not rejected. */
export function readEnvironmentStoreRecords(
  userDataPath: string,
  options: EnvironmentStoreRecordsReadOptions = {}
): EnvironmentStoreRecords {
  const path = getEnvironmentStorePath(userDataPath)
  let text: string
  try {
    const read = readEnvironmentRegistryFile(path, MAX_RUNTIME_ENVIRONMENT_STORE_FILE_BYTES)
    if (!read) {
      if (options.requireStoreFile) {
        throw invalidEnvironmentStoreError(path)
      }
      return { environments: [], unreadable: [] }
    }
    text = read.buffer.toString('utf8')
  } catch {
    throw invalidEnvironmentStoreError(path)
  }
  if (options.recoverBlankStore && isBlankFileContent(text)) {
    return { environments: [], unreadable: [], blankFile: true }
  }
  return parseEnvironmentStoreRecordsText(path, text)
}

function invalidEnvironmentStoreError(path: string): RuntimeEnvironmentStoreError {
  return new RuntimeEnvironmentStoreError(
    'runtime_error',
    `Could not read Orca environments at ${path}; the file is invalid.`
  )
}

/** Parses bytes already read from `path`; the error matches a failed read of that file. */
export function parseEnvironmentStoreRecordsText(
  path: string,
  text: string
): EnvironmentStoreRecords {
  let records: unknown[]
  try {
    records = StoreEnvelopeSchema.parse(JSON.parse(text)).environments
  } catch {
    throw invalidEnvironmentStoreError(path)
  }
  const result: EnvironmentStoreRecords = { environments: [], unreadable: [] }
  for (const raw of records) {
    const environment = parseRecord(raw)
    if (environment) {
      result.environments.push(environment)
    } else {
      result.unreadable.push({ id: recordId(raw), raw })
    }
  }
  return result
}

export function backUpBlankEnvironmentStore(userDataPath: string): void {
  const path = getEnvironmentStorePath(userDataPath)
  const backupPath = `${path}.corrupt-${Date.now()}-${process.pid}`
  copyFileSync(path, backupPath, constants.COPYFILE_EXCL)
  hardenExistingSecureFile(backupPath)
  warnUnreadableEnvironmentState(`${path} held no data; kept a copy at ${backupPath}.`)
}

const warned = new Set<string>()
let warningSink = (message: string): void => console.warn(`[runtime-environments] ${message}`)
export function setEnvironmentStoreWarningSink(sink: (message: string) => void): void {
  warningSink = sink
}

/** Logs once per distinct message so per-round-trip reads do not flood the log. */
export function warnUnreadableEnvironmentState(message: string): void {
  if (warned.has(message)) {
    return
  }
  warned.add(message)
  warningSink(message)
}
