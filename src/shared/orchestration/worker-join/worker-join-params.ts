import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { HOST_TRUST_TIERS, WORK_WEIGHTS } from '../hosts/host-registry-contract'
import { HOST_JOIN_LINK_MAX_TTL_SECONDS, JOIN_LINK_KINDS } from './worker-join-contract'
import { JOIN_LINK_MAX_CHARACTERS } from './worker-join-link'
import {
  JOINABLE_POOL_MODES,
  MAX_POD_SLOTS,
  POOL_MANAGER_LINK_LABEL,
  POOL_VOLUME_ON_RETIRE
} from './pool-on-demand-settings'

const poolName = () =>
  z
    .string()
    .min(1)
    .max(40)
    .regex(/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/)

export const WorkerJoinLinkCreateParams = lazyZodSchema(() =>
  z
    .object({
      kind: z.enum(JOIN_LINK_KINDS),
      pool: poolName().optional(),
      label: z.string().min(1).max(80).optional(),
      trust: z.enum(HOST_TRUST_TIERS).optional(),
      ttlSeconds: z.number().int().min(60).max(HOST_JOIN_LINK_MAX_TTL_SECONDS).optional()
    })
    .strict()
    .refine((p) => (p.kind === 'pool') === (p.pool !== undefined), {
      message: 'pool links name their pool; host links name none'
    })
    .refine((p) => p.label !== POOL_MANAGER_LINK_LABEL, {
      message: `${POOL_MANAGER_LINK_LABEL} is reserved for the pool manager's own link`
    })
)

export const WorkerJoinLinkListParams = lazyZodSchema(() => z.object({}).strict())
export const WorkerJoinLinkRevokeParams = lazyZodSchema(() =>
  z.object({ id: z.string().min(1).max(64) }).strict()
)
export const JoinedWorkerListParams = lazyZodSchema(() => z.object({}).strict())
export const JoinedWorkerRemoveParams = lazyZodSchema(() =>
  z.object({ host: z.string().min(1).max(256) }).strict()
)

/** repository@sha256:<64 hex>: a pool's image is always pinned by digest. */
export const WORKER_IMAGE_DIGEST = /^[a-z0-9][a-z0-9._/:-]*@sha256:[0-9a-f]{64}$/
const K8S_NAME = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/

const PodSize = () =>
  z
    .object({
      cpu: z.number().positive().max(64),
      memoryMib: z.number().int().min(512).max(262_144),
      ephemeralMib: z.number().int().nonnegative().max(1_048_576).default(0)
    })
    .strict()

export const OnDemandSettingsSchema = lazyZodSchema(() =>
  z
    .object({
      minIdle: z.number().int().min(0).max(64),
      maxPods: z.number().int().min(1).max(256),
      maxSize: PodSize().nullable(),
      // Absent: older pools (heavy work sized like any other), or an edit that keeps the stored one.
      heavySize: PodSize().nullable().optional(),
      totalCpu: z.number().positive().max(4096).nullable(),
      totalMemoryMib: z.number().int().min(512).max(16_777_216).nullable(),
      idleTimeoutMinutes: z.number().int().min(0).max(10_080)
    })
    .strict()
    .refine((s) => s.minIdle <= s.maxPods, { message: 'min idle pods cannot exceed max pods' })
    .refine(
      (s) =>
        !s.heavySize ||
        ((s.totalCpu === null || s.heavySize.cpu <= s.totalCpu) &&
          (s.totalMemoryMib === null || s.heavySize.memoryMib <= s.totalMemoryMib)),
      { message: 'the heavy pod size cannot exceed the total CPU or RAM', path: ['heavySize'] }
    )
)

export const JoinablePoolInputSchema = lazyZodSchema(() =>
  z
    .object({
      name: poolName(),
      maxMembers: z.number().int().min(1).max(64),
      // null: Auto, agents start while the pod's free RAM, CPU and disk cover them.
      // 16: older builds drop a stored pool with more.
      memberMaxWorkers: z.number().int().min(1).max(MAX_POD_SLOTS).nullable().default(null),
      accepts: z.array(z.enum(WORK_WEIGHTS)).min(1).default(['light', 'heavy']),
      labels: z.record(z.string().max(63), z.string().max(63)),
      trust: z.enum(HOST_TRUST_TIERS),
      size: PodSize(),
      image: z.string().max(512).regex(WORKER_IMAGE_DIGEST),
      namespace: z.string().min(1).max(63).regex(K8S_NAME),
      // Absent on pools made before it was a choice: they kept a volume per pod.
      persistentStorage: z.boolean().optional(),
      storageClass: z.string().min(1).max(253).nullable(),
      storageGib: z.number().int().min(1).max(4096),
      // An edit without it keeps the stored value; null clears it.
      volumeOnRetire: z.enum(POOL_VOLUME_ON_RETIRE).nullable().optional(),
      mode: z.enum(JOINABLE_POOL_MODES).optional(),
      onDemand: OnDemandSettingsSchema.optional(),
      managerCpu: z.number().positive().max(16).optional(),
      managerMemoryMib: z.number().int().min(128).max(65_536).optional(),
      networkPolicy: z.boolean().optional(),
      // The image the pool's manager last reported running; set by the coordinator, not the form.
      runningImage: z.string().max(512).regex(WORKER_IMAGE_DIGEST).optional(),
      // Set by the coordinator from its manager's reports, not the form.
      podSizes: z.record(z.string().min(1).max(253), PodSize()).optional()
    })
    .strict()
)

export const JoinablePoolCreateParams = lazyZodSchema(() =>
  z.object({ pool: JoinablePoolInputSchema }).strict()
)
/** Every setting of an existing pool; what the manager reads applies now, chart values need helm. */
export const JoinablePoolUpdateParams = lazyZodSchema(() =>
  z.object({ pool: JoinablePoolInputSchema }).strict()
)
export const JoinablePoolListParams = lazyZodSchema(() => z.object({}).strict())
export const JoinablePoolNameParams = lazyZodSchema(() => z.object({ pool: poolName() }).strict())
/** preview: the command with masked links, nothing minted (to show it). */
export const JoinablePoolInstallCommandParams = lazyZodSchema(() =>
  z.object({ pool: poolName(), preview: z.boolean().optional() }).strict()
)

export const WorkerJoinLocalParams = lazyZodSchema(() =>
  z.object({ link: z.string().min(1).max(JOIN_LINK_MAX_CHARACTERS) }).strict()
)
export const WorkerImageSetParams = lazyZodSchema(() =>
  z
    .object({
      image: z.string().max(512).regex(WORKER_IMAGE_DIGEST).nullable(),
      version: z.string().min(1).max(64).nullable().optional()
    })
    .strict()
)
const OCI_CHART = /^oci:\/\/[a-z0-9][a-z0-9._/:-]*$/
const CHART_VERSION = /^[0-9A-Za-z][0-9A-Za-z.+-]{0,63}$/

export const WorkerChartSetParams = lazyZodSchema(() =>
  z.union([
    z
      .object({
        ref: z.string().max(512).regex(OCI_CHART),
        version: z.string().regex(CHART_VERSION)
      })
      .strict(),
    z.object({ ref: z.null() }).strict()
  ])
)
export const WorkerImageGetParams = lazyZodSchema(() => z.object({}).strict())
export const WorkerJoinLeaveLocalParams = lazyZodSchema(() => z.object({}).strict())

const PodSizeOut = () =>
  z.object({ cpu: z.number(), memoryMib: z.number(), ephemeralMib: z.number() })

/** Coordinator -> the pool's manager (a joined Orca with ORCA_POOL_MANAGER=1). */
export const PoolManagerSyncParamsSchema = lazyZodSchema(() =>
  z
    .object({
      pool: poolName(),
      create: z
        .array(
          z.object({
            size: PodSizeOut(),
            demand: z.string().max(256).nullable(),
            volume: z.string().max(63).regex(K8S_NAME).nullable().or(z.literal('new'))
          })
        )
        .max(64),
      delete: z.array(z.string().max(63).regex(K8S_NAME)).max(256),
      mark: z
        .array(z.object({ name: z.string().max(63).regex(K8S_NAME), used: z.boolean() }))
        .max(256),
      deleteVolumes: z.array(z.string().max(63).regex(K8S_NAME)).max(256).optional()
    })
    .strict()
)
