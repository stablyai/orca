import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { readNodeFileSyncWithinLimit } from '../../file-content/node-bounded-file-reader'
import {
  JsonStringifyByteLimitError,
  stringifyJsonWithinByteLimit
} from '../../json-stream/node-bounded-json-stringify'
import { writeSecureJsonFileWithinLimit } from '../../secure-storage/bounded-secure-json-file'
import { hardenExistingSecureFile } from '../../secure-storage/secure-file'
import {
  EphemeralVmRuntimeRecordSchema,
  type EphemeralVmRuntimeRecord
} from './ephemeral-vm-runtimes'

const EPHEMERAL_VM_RUNTIME_FEATURES_FILE = 'orca-ephemeral-vm-runtime-features.json'
const EPHEMERAL_VM_RUNTIME_BEFORE_SUSPEND_FILE = 'orca-ephemeral-vm-runtime-before-suspend.json'
export const MAX_EPHEMERAL_VM_RUNTIME_FEATURE_STORE_FILE_BYTES = 1024 * 1024

type FeatureIdentityKey = Pick<EphemeralVmRuntimeRecord, 'id' | 'recipeId' | 'createdAt'>

// Exact merge-base checkout-feature schema so older rollback builds never reject checkout records.
const EphemeralVmRuntimeFeatureEntrySchema = lazyZodSchema(() =>
  z
    .object({
      id: z.string().min(1),
      recipeId: z.string().min(1),
      createdAt: z.number().finite(),
      recipeCheckoutMode: z.enum(['orca-worktree', 'provisioned-root']).optional(),
      resultCheckoutMode: z.literal('provisioned-root').optional()
    })
    .strict()
)

// Dedicated rollback-safe sidecar schema that older builds never read or parse.
const EphemeralVmRuntimeBeforeSuspendEntrySchema = lazyZodSchema(() =>
  z
    .object({
      id: z.string().min(1),
      recipeId: z.string().min(1),
      createdAt: z.number().finite(),
      recipeBeforeSuspend: z.string().min(1)
    })
    .strict()
)

export type EphemeralVmRuntimeCheckoutFeatureEntry = z.infer<
  typeof EphemeralVmRuntimeFeatureEntrySchema
>
export type EphemeralVmRuntimeBeforeSuspendEntry = z.infer<
  typeof EphemeralVmRuntimeBeforeSuspendEntrySchema
>
export type EphemeralVmRuntimeFeatureEntry = EphemeralVmRuntimeCheckoutFeatureEntry & {
  recipeBeforeSuspend?: string
}

const EphemeralVmRuntimeFeatureStoreSchema = lazyZodSchema(() =>
  z
    .object({
      version: z.literal(1),
      records: z.array(z.unknown())
    })
    .strict()
)

type FeatureSidecarSnapshot<T> =
  | { writable: true; entries: T[]; retainedRecords: unknown[] }
  | { writable: false; entries: []; retainedRecords: [] }

export type EphemeralVmRuntimeFeatureStoreSnapshot = {
  writable: boolean
  features: EphemeralVmRuntimeFeatureEntry[]
  checkout: FeatureSidecarSnapshot<EphemeralVmRuntimeCheckoutFeatureEntry>
  beforeSuspend: FeatureSidecarSnapshot<EphemeralVmRuntimeBeforeSuspendEntry>
}

export function getEphemeralVmRuntimeFeatureStorePath(userDataPath: string): string {
  return join(userDataPath, EPHEMERAL_VM_RUNTIME_FEATURES_FILE)
}

export function getEphemeralVmRuntimeBeforeSuspendStorePath(userDataPath: string): string {
  return join(userDataPath, EPHEMERAL_VM_RUNTIME_BEFORE_SUSPEND_FILE)
}

export function assertEphemeralVmRuntimeFeaturesCanPersist(
  userDataPath: string,
  args: {
    id: string
    recipeId: string
    createdAt: number
    checkoutMode?: NonNullable<NonNullable<EphemeralVmRuntimeRecord['recipe']>['checkoutMode']>
    beforeSuspend?: string
  }
): void {
  if (!args.checkoutMode && !args.beforeSuspend) {
    return
  }
  const snapshot = readEphemeralVmRuntimeFeatureStore(userDataPath)
  try {
    if (args.checkoutMode) {
      if (!snapshot.checkout.writable) {
        throw new Error('Could not preserve ephemeral VM runtime compatibility metadata.')
      }
      const requiredCheckout: EphemeralVmRuntimeCheckoutFeatureEntry = {
        id: args.id,
        recipeId: args.recipeId,
        createdAt: args.createdAt,
        recipeCheckoutMode: args.checkoutMode,
        ...(args.checkoutMode === 'provisioned-root'
          ? { resultCheckoutMode: 'provisioned-root' }
          : {})
      }
      assertSidecarCanPersist(
        snapshot.checkout,
        mergeFeatureEntries(snapshot.checkout.entries, [requiredCheckout])
      )
    }
    if (args.beforeSuspend) {
      if (!snapshot.beforeSuspend.writable) {
        throw new Error('Could not preserve ephemeral VM runtime compatibility metadata.')
      }
      const requiredBeforeSuspend: EphemeralVmRuntimeBeforeSuspendEntry = {
        id: args.id,
        recipeId: args.recipeId,
        createdAt: args.createdAt,
        recipeBeforeSuspend: args.beforeSuspend
      }
      assertSidecarCanPersist(
        snapshot.beforeSuspend,
        mergeFeatureEntries(snapshot.beforeSuspend.entries, [requiredBeforeSuspend])
      )
    }
  } catch (error) {
    if (error instanceof JsonStringifyByteLimitError) {
      throw new Error(
        'Could not preserve ephemeral VM runtime compatibility metadata; the feature store exceeds its durable capacity.'
      )
    }
    throw error
  }
}

export function readEphemeralVmRuntimeFeatureStore(
  userDataPath: string
): EphemeralVmRuntimeFeatureStoreSnapshot {
  let checkout: FeatureSidecarSnapshot<EphemeralVmRuntimeCheckoutFeatureEntry> = {
    writable: true,
    entries: [],
    retainedRecords: []
  }
  let beforeSuspend: FeatureSidecarSnapshot<EphemeralVmRuntimeBeforeSuspendEntry> = {
    writable: true,
    entries: [],
    retainedRecords: []
  }
  const files: {
    path: string
    apply: (records: unknown[] | null) => void
  }[] = [
    {
      path: getEphemeralVmRuntimeFeatureStorePath(userDataPath),
      apply: (records) => {
        checkout = records
          ? parseSidecarRecords(records, EphemeralVmRuntimeFeatureEntrySchema)
          : { writable: false, entries: [], retainedRecords: [] }
      }
    },
    {
      path: getEphemeralVmRuntimeBeforeSuspendStorePath(userDataPath),
      apply: (records) => {
        beforeSuspend = records
          ? parseSidecarRecords(records, EphemeralVmRuntimeBeforeSuspendEntrySchema)
          : { writable: false, entries: [], retainedRecords: [] }
      }
    }
  ]
  for (const file of files) {
    if (!existsSync(file.path)) {
      continue
    }
    try {
      hardenExistingSecureFile(file.path)
      const parsed = EphemeralVmRuntimeFeatureStoreSchema.parse(
        JSON.parse(
          readNodeFileSyncWithinLimit(
            file.path,
            MAX_EPHEMERAL_VM_RUNTIME_FEATURE_STORE_FILE_BYTES
          ).buffer.toString('utf8')
        )
      )
      file.apply(parsed.records)
    } catch {
      file.apply(null)
    }
  }
  return {
    writable: checkout.writable && beforeSuspend.writable,
    features: combineRuntimeFeatureEntries(checkout.entries, beforeSuspend.entries),
    checkout,
    beforeSuspend
  }
}

export function canPersistEphemeralVmRuntimeFeatures(
  snapshot: EphemeralVmRuntimeFeatureStoreSnapshot,
  features: readonly EphemeralVmRuntimeFeatureEntry[]
): boolean {
  const { checkout, beforeSuspend } = splitFeatureEntries(features)
  return (
    (checkout.length === 0 || snapshot.checkout.writable) &&
    (beforeSuspend.length === 0 || snapshot.beforeSuspend.writable)
  )
}

export function writeEphemeralVmRuntimeFeatureStore(
  userDataPath: string,
  snapshot: EphemeralVmRuntimeFeatureStoreSnapshot,
  features: EphemeralVmRuntimeFeatureEntry[]
): void {
  const { checkout, beforeSuspend } = splitFeatureEntries(features)
  const writes: { path: string; value: { version: 1; records: unknown[] } }[] = []
  if (checkout.length > 0 && !snapshot.checkout.writable) {
    throw new Error('The ephemeral VM runtime feature store is not writable.')
  }
  if (snapshot.checkout.writable && !entriesEqual(snapshot.checkout.entries, checkout)) {
    writes.push({
      path: getEphemeralVmRuntimeFeatureStorePath(userDataPath),
      value: sidecarStoreValue(snapshot.checkout, checkout)
    })
  }
  if (beforeSuspend.length > 0 && !snapshot.beforeSuspend.writable) {
    throw new Error('The ephemeral VM runtime feature store is not writable.')
  }
  if (
    snapshot.beforeSuspend.writable &&
    !entriesEqual(snapshot.beforeSuspend.entries, beforeSuspend)
  ) {
    writes.push({
      path: getEphemeralVmRuntimeBeforeSuspendStorePath(userDataPath),
      value: sidecarStoreValue(snapshot.beforeSuspend, beforeSuspend)
    })
  }
  for (const write of writes) {
    writeSecureJsonFileWithinLimit(
      write.path,
      write.value,
      MAX_EPHEMERAL_VM_RUNTIME_FEATURE_STORE_FILE_BYTES,
      { durable: true }
    )
  }
}

function assertSidecarCanPersist<T extends FeatureIdentityKey>(
  sidecar: Extract<FeatureSidecarSnapshot<T>, { writable: true }>,
  entries: T[]
): void {
  stringifyJsonWithinByteLimit(
    sidecarStoreValue(sidecar, entries),
    MAX_EPHEMERAL_VM_RUNTIME_FEATURE_STORE_FILE_BYTES
  )
}

function mergeFeatureEntries<T extends FeatureIdentityKey>(
  existing: readonly T[],
  required: readonly T[]
): T[] {
  const merged = new Map(existing.map((entry) => [featureIdentity(entry), entry]))
  for (const entry of required) {
    merged.set(featureIdentity(entry), entry)
  }
  return sortRuntimeFeatures([...merged.values()])
}

function splitFeatureEntries(features: readonly EphemeralVmRuntimeFeatureEntry[]): {
  checkout: EphemeralVmRuntimeCheckoutFeatureEntry[]
  beforeSuspend: EphemeralVmRuntimeBeforeSuspendEntry[]
} {
  const checkout: EphemeralVmRuntimeCheckoutFeatureEntry[] = []
  const beforeSuspend: EphemeralVmRuntimeBeforeSuspendEntry[] = []
  for (const entry of features) {
    if (entry.recipeCheckoutMode || entry.resultCheckoutMode) {
      checkout.push({
        id: entry.id,
        recipeId: entry.recipeId,
        createdAt: entry.createdAt,
        ...(entry.recipeCheckoutMode ? { recipeCheckoutMode: entry.recipeCheckoutMode } : {}),
        ...(entry.resultCheckoutMode ? { resultCheckoutMode: entry.resultCheckoutMode } : {})
      })
    }
    if (entry.recipeBeforeSuspend) {
      beforeSuspend.push({
        id: entry.id,
        recipeId: entry.recipeId,
        createdAt: entry.createdAt,
        recipeBeforeSuspend: entry.recipeBeforeSuspend
      })
    }
  }
  return {
    checkout: sortRuntimeFeatures(checkout),
    beforeSuspend: sortRuntimeFeatures(beforeSuspend)
  }
}

export function combineRuntimeFeatureEntries(
  checkoutEntries: readonly EphemeralVmRuntimeCheckoutFeatureEntry[],
  beforeSuspendEntries: readonly EphemeralVmRuntimeBeforeSuspendEntry[]
): EphemeralVmRuntimeFeatureEntry[] {
  const byIdentity = new Map<string, EphemeralVmRuntimeFeatureEntry>()
  for (const entry of checkoutEntries) {
    byIdentity.set(featureIdentity(entry), { ...entry })
  }
  for (const entry of beforeSuspendEntries) {
    const key = featureIdentity(entry)
    const existing = byIdentity.get(key)
    byIdentity.set(key, existing ? { ...existing, ...entry } : { ...entry })
  }
  return sortRuntimeFeatures([...byIdentity.values()])
}

export function featureEntryFromRuntime(
  runtime: EphemeralVmRuntimeRecord
): EphemeralVmRuntimeFeatureEntry | null {
  const recipeCheckoutMode = runtime.recipe?.checkoutMode
  const resultCheckoutMode =
    runtime.recipeResult?.schemaVersion === 2 ? runtime.recipeResult.checkoutMode : undefined
  const recipeBeforeSuspend = runtime.recipe?.beforeSuspend
  if (!recipeCheckoutMode && !resultCheckoutMode && !recipeBeforeSuspend) {
    return null
  }
  return {
    id: runtime.id,
    recipeId: runtime.recipeId,
    createdAt: runtime.createdAt,
    ...(recipeCheckoutMode ? { recipeCheckoutMode } : {}),
    ...(resultCheckoutMode ? { resultCheckoutMode } : {}),
    ...(recipeBeforeSuspend ? { recipeBeforeSuspend } : {})
  }
}

export function restoreRuntimeFeatureList(
  runtimes: readonly EphemeralVmRuntimeRecord[],
  features: readonly EphemeralVmRuntimeFeatureEntry[]
): EphemeralVmRuntimeRecord[] {
  const byIdentity = new Map<string, EphemeralVmRuntimeFeatureEntry>()
  for (const feature of features) {
    const identity = featureIdentity(feature)
    if (!byIdentity.has(identity)) {
      byIdentity.set(identity, feature)
    }
  }
  return runtimes.map((runtime) =>
    restoreRuntimeFeatures(runtime, byIdentity.get(featureIdentity(runtime)))
  )
}

function restoreRuntimeFeatures(
  runtime: EphemeralVmRuntimeRecord,
  feature: EphemeralVmRuntimeFeatureEntry | undefined
): EphemeralVmRuntimeRecord {
  if (!feature) {
    return runtime
  }
  return EphemeralVmRuntimeRecordSchema.parse({
    ...runtime,
    ...(runtime.recipe && (feature.recipeCheckoutMode || feature.recipeBeforeSuspend)
      ? {
          recipe: {
            ...runtime.recipe,
            ...(feature.recipeCheckoutMode ? { checkoutMode: feature.recipeCheckoutMode } : {}),
            ...(feature.recipeBeforeSuspend ? { beforeSuspend: feature.recipeBeforeSuspend } : {})
          }
        }
      : {}),
    ...(feature.resultCheckoutMode && runtime.recipeResult
      ? {
          recipeResult: {
            ...runtime.recipeResult,
            schemaVersion: 2,
            checkoutMode: feature.resultCheckoutMode
          }
        }
      : {})
  })
}

export function runtimeFeaturesEqual(
  left: EphemeralVmRuntimeRecord,
  right: EphemeralVmRuntimeRecord
): boolean {
  return (
    JSON.stringify(featureEntryFromRuntime(left)) === JSON.stringify(featureEntryFromRuntime(right))
  )
}

export function featureIdentity(value: FeatureIdentityKey): string {
  return `${value.id}\0${value.recipeId}\0${value.createdAt}`
}

export function parseEphemeralVmRuntimeFeatureStoreJson(
  text: string
): EphemeralVmRuntimeCheckoutFeatureEntry[] {
  return parseSidecarRecords(
    EphemeralVmRuntimeFeatureStoreSchema.parse(JSON.parse(text)).records,
    EphemeralVmRuntimeFeatureEntrySchema
  ).entries
}

export function parseEphemeralVmRuntimeBeforeSuspendStoreJson(
  text: string
): EphemeralVmRuntimeBeforeSuspendEntry[] {
  return parseSidecarRecords(
    EphemeralVmRuntimeFeatureStoreSchema.parse(JSON.parse(text)).records,
    EphemeralVmRuntimeBeforeSuspendEntrySchema
  ).entries
}

function parseSidecarRecords<T extends FeatureIdentityKey>(
  records: unknown[],
  schema: { safeParse: (value: unknown) => { success: true; data: T } | { success: false } }
): FeatureSidecarSnapshot<T> {
  const entries: T[] = []
  const retainedRecords: unknown[] = []
  const identities = new Map<string, string>()
  for (const record of records) {
    const parsed = schema.safeParse(record)
    if (!parsed.success) {
      retainedRecords.push(record)
      continue
    }
    const identity = featureIdentity(parsed.data)
    const serialized = JSON.stringify(parsed.data)
    const existing = identities.get(identity)
    if (existing && existing !== serialized) {
      return { writable: false, entries: [], retainedRecords: [] }
    }
    if (!existing) {
      identities.set(identity, serialized)
      entries.push(parsed.data)
    }
  }
  return { writable: true, entries: sortRuntimeFeatures(entries), retainedRecords }
}

export function sortRuntimeFeatures<T extends FeatureIdentityKey>(features: readonly T[]): T[] {
  return features
    .map((feature) => ({ feature, identity: featureIdentity(feature) }))
    .sort((left, right) => left.identity.localeCompare(right.identity, 'en'))
    .map(({ feature }) => feature)
}

function entriesEqual<T>(left: readonly T[], right: readonly T[]): boolean {
  return JSON.stringify(left) === JSON.stringify(right)
}

function sidecarStoreValue<T extends FeatureIdentityKey>(
  sidecar: Extract<FeatureSidecarSnapshot<T>, { writable: true }>,
  entries: T[]
): { version: 1; records: unknown[] } {
  return {
    version: 1,
    records: [...sortRuntimeFeatures(entries), ...sidecar.retainedRecords]
  }
}
