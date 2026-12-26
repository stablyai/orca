import type { HostTrustTier } from '../hosts/host-registry-contract'
import type {
  JoinablePool,
  JoinablePoolInput,
  JoinablePoolSize
} from '../worker-join/worker-join-contract'
import { JoinablePoolInputSchema } from '../worker-join/worker-join-params'
import {
  DEFAULT_ON_DEMAND_SETTINGS,
  RECOMMENDED_POD_SIZE,
  onDemandSettings,
  podSlots,
  poolMode,
  type JoinablePoolMode,
  type PoolVolumeOnRetire
} from '../worker-join/pool-on-demand-settings'

/** Pod sizes the dialog offers; any field stays editable after picking one. */
export const POD_SIZE_PRESETS = {
  small: { cpu: '1', memoryGib: '2' },
  medium: { cpu: '2', memoryGib: '4' },
  large: { cpu: '4', memoryGib: '8' }
} as const
export type PodSizePreset = keyof typeof POD_SIZE_PRESETS
export const POD_SIZE_KEYS: readonly PodSizePreset[] = ['small', 'medium', 'large']

/** The Create joinable pool form as typed: text fields stay text until submit. */
export type JoinablePoolForm = {
  name: string
  /** on-demand (new pools): a pod per worker; fixed: a StatefulSet of maxMembers pods. */
  mode: JoinablePoolMode
  /** Pods the chart runs; each joins as one worker host (one seat). */
  maxMembers: string
  cpu: string
  memoryGib: string
  image: string
  /** Empty: the pool name. */
  namespace: string
  labels: string
  trust: HostTrustTier
  /** Empty: Auto, agents start on a pod while its free RAM, CPU and disk cover them. */
  agentsPerPod: string
  persistentStorage: boolean
  storageClass: string
  storageGib: string
  /** on-demand with persistent storage: a retired pod's volume is kept for the next pod, or deleted. */
  volumeOnRetire: PoolVolumeOnRetire
  /** Pod disk (GiB); on-demand pods ask for it as ephemeral storage. */
  diskGib: string
  /** on-demand: warm pods kept ready, and pods at once. */
  minIdle: string
  maxPods: string
  /** on-demand: the largest pod one start may ask for; empty: no cap. */
  maxCpu: string
  maxMemoryGib: string
  maxDiskGib: string
  /** on-demand: the least pod heavy work gets; all empty: off. */
  heavyCpu: string
  heavyMemoryGib: string
  heavyDiskGib: string
  /** on-demand: caps on all pods together; empty: none. */
  totalCpu: string
  totalMemoryGib: string
  idleTimeoutMinutes: string
}

const MIB_PER_GIB = 1024

/** Volume each agent's worktrees get on a pod: the recommended volume holds every agent's. */
export const STORAGE_GIB_PER_AGENT = 20

/** The recommended values every field starts with; image is the coordinator's worker image. */
export function joinablePoolFormDefaults(workerImage: string | null): JoinablePoolForm {
  return {
    name: '',
    mode: 'on-demand',
    maxMembers: '3',
    ...POD_SIZE_PRESETS.medium,
    diskGib: String(RECOMMENDED_POD_SIZE.ephemeralMib / 1024),
    minIdle: String(DEFAULT_ON_DEMAND_SETTINGS.minIdle),
    maxPods: String(DEFAULT_ON_DEMAND_SETTINGS.maxPods),
    maxCpu: '',
    maxMemoryGib: '',
    maxDiskGib: '',
    heavyCpu: '',
    heavyMemoryGib: '',
    heavyDiskGib: '',
    totalCpu: '',
    totalMemoryGib: '',
    idleTimeoutMinutes: String(DEFAULT_ON_DEMAND_SETTINGS.idleTimeoutMinutes),
    image: workerImage ?? '',
    namespace: '',
    labels: '',
    trust: 'restricted',
    agentsPerPod: '',
    persistentStorage: false,
    storageClass: '',
    storageGib: String(STORAGE_GIB_PER_AGENT * 2),
    volumeOnRetire: 'reuse'
  }
}

/** The pod size the form's CPU and RAM fields describe (unreadable fields count as 0, no disk). */
export function formPodSize(form: Pick<JoinablePoolForm, 'cpu' | 'memoryGib'>): JoinablePoolSize {
  return {
    cpu: Number(form.cpu) || 0,
    memoryMib: Math.round((Number(form.memoryGib) || 0) * MIB_PER_GIB),
    ephemeralMib: 0
  }
}

/** The volume size that fits the agents a pod of the form's size runs. */
export function recommendedStorageGib(
  form: Pick<JoinablePoolForm, 'cpu' | 'memoryGib' | 'agentsPerPod'>
): number {
  const agents = Number(form.agentsPerPod.trim())
  const size = formPodSize(form)
  return (
    STORAGE_GIB_PER_AGENT * podSlots(size, Number.isInteger(agents) && agents > 0 ? agents : null)
  )
}

/** The preset the CPU and RAM fields match, or null once edited away from all of them. */
export function podSizePresetOf(
  form: Pick<JoinablePoolForm, 'cpu' | 'memoryGib'>
): PodSizePreset | null {
  const match = POD_SIZE_KEYS.find(
    (key) =>
      Number(POD_SIZE_PRESETS[key].cpu) === Number(form.cpu) &&
      Number(POD_SIZE_PRESETS[key].memoryGib) === Number(form.memoryGib)
  )
  return match ?? null
}

/** The Orca versions to warn about when the image is the worker image and carries another version. */
export function workerImageVersionMismatch(
  image: string,
  workerImage: { image: string; version: string | null } | null,
  coordinatorVersion: string | null
): { image: string; coordinator: string } | null {
  if (
    !workerImage ||
    workerImage.image !== image.trim() ||
    !workerImage.version ||
    !coordinatorVersion
  ) {
    return null
  }
  return workerImage.version === coordinatorVersion
    ? null
    : { image: workerImage.version, coordinator: coordinatorVersion }
}

const gib = (mib: number): string => String(Math.round((mib / MIB_PER_GIB) * 100) / 100)

/** An existing pool as the edit form shows it. */
export function joinablePoolFormOf(pool: JoinablePool): JoinablePoolForm {
  const onDemand = onDemandSettings(pool)
  return {
    name: pool.name,
    mode: poolMode(pool),
    maxMembers: String(pool.maxMembers),
    cpu: String(pool.size.cpu),
    memoryGib: gib(pool.size.memoryMib),
    image: pool.image,
    namespace: pool.namespace,
    labels: Object.entries(pool.labels)
      .map(([k, v]) => `${k}=${v}`)
      .join(', '),
    trust: pool.trust,
    agentsPerPod: pool.memberMaxWorkers === null ? '' : String(pool.memberMaxWorkers),
    persistentStorage: pool.persistentStorage ?? true,
    storageClass: pool.storageClass ?? '',
    storageGib: String(pool.storageGib),
    volumeOnRetire: pool.volumeOnRetire ?? 'reuse',
    diskGib: pool.size.ephemeralMib ? gib(pool.size.ephemeralMib) : '',
    minIdle: String(onDemand.minIdle),
    maxPods: String(onDemand.maxPods),
    maxCpu: onDemand.maxSize ? String(onDemand.maxSize.cpu) : '',
    maxMemoryGib: onDemand.maxSize ? gib(onDemand.maxSize.memoryMib) : '',
    maxDiskGib: onDemand.maxSize?.ephemeralMib ? gib(onDemand.maxSize.ephemeralMib) : '',
    heavyCpu: onDemand.heavySize ? String(onDemand.heavySize.cpu) : '',
    heavyMemoryGib: onDemand.heavySize ? gib(onDemand.heavySize.memoryMib) : '',
    heavyDiskGib: onDemand.heavySize?.ephemeralMib ? gib(onDemand.heavySize.ephemeralMib) : '',
    totalCpu: onDemand.totalCpu === null ? '' : String(onDemand.totalCpu),
    totalMemoryGib: onDemand.totalMemoryMib === null ? '' : gib(onDemand.totalMemoryMib),
    idleTimeoutMinutes: String(onDemand.idleTimeoutMinutes)
  }
}

/** What saving an edit does: live settings apply now, chart values need `helm upgrade`. */
export function joinablePoolEditImpact(
  before: JoinablePool,
  after: JoinablePoolInput
): { live: boolean; helm: boolean } {
  const chartKeys = [
    'image',
    'persistentStorage',
    'storageClass',
    'storageGib',
    'managerCpu',
    'managerMemoryMib',
    'networkPolicy'
  ] as const
  // A field the edit does not carry keeps its stored value (the coordinator merges).
  const changed = (k: keyof JoinablePoolInput) =>
    after[k] !== undefined && JSON.stringify(before[k] ?? null) !== JSON.stringify(after[k] ?? null)
  const helm =
    chartKeys.some(changed) ||
    // Absent is the chart's reuse.
    (after.volumeOnRetire !== undefined &&
      (before.volumeOnRetire ?? 'reuse') !== (after.volumeOnRetire ?? 'reuse')) ||
    (poolMode(before) === 'fixed' &&
      (before.maxMembers !== after.maxMembers ||
        JSON.stringify(before.size) !== JSON.stringify(after.size)))
  const liveKeys = ['size', 'labels', 'trust', 'accepts', 'memberMaxWorkers', 'maxMembers'] as const
  const kept = Object.entries(after.onDemand ?? {}).filter(([, value]) => value !== undefined)
  const onDemandAfter = { onDemand: { ...onDemandSettings(before), ...Object.fromEntries(kept) } }
  const live =
    liveKeys.some((k) => JSON.stringify(before[k] ?? null) !== JSON.stringify(after[k] ?? null)) ||
    (after.onDemand !== undefined &&
      JSON.stringify(onDemandSettings(before)) !== JSON.stringify(onDemandSettings(onDemandAfter)))
  return { live, helm }
}

const optionalNumber = (text: string): number | null => (text.trim() === '' ? null : Number(text))
const mibOf = (gibText: string): number => Math.round(Number(gibText) * MIB_PER_GIB)

/** "a=b, c=d" -> { a: 'b', c: 'd' }; null when an entry has no `=`. */
function readLabels(text: string): Record<string, string> | null {
  const entries = text
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
  const labels: Record<string, string> = {}
  for (const entry of entries) {
    const at = entry.indexOf('=')
    if (at <= 0) {
      return null
    }
    labels[entry.slice(0, at).trim()] = entry.slice(at + 1).trim()
  }
  return labels
}

/** The pool the coordinator would accept, or the first field the schema refuses. */
export function readJoinablePoolForm(
  form: JoinablePoolForm
): { ok: true; pool: JoinablePoolInput } | { ok: false; field: string } {
  const labels = readLabels(form.labels)
  if (labels === null) {
    return { ok: false, field: 'labels' }
  }
  const agents = form.agentsPerPod.trim()
  const name = form.name.trim()
  const onDemand = form.mode === 'on-demand'
  const maxCpu = optionalNumber(form.maxCpu)
  const maxMemory = optionalNumber(form.maxMemoryGib)
  const totalMemory = optionalNumber(form.totalMemoryGib)
  const heavyCpu = optionalNumber(form.heavyCpu)
  const heavyMemory = optionalNumber(form.heavyMemoryGib)
  const heavyDisk = optionalNumber(form.heavyDiskGib)
  const parsed = JoinablePoolInputSchema.safeParse({
    name,
    mode: form.mode,
    maxMembers: onDemand ? Math.min(64, Number(form.maxPods)) : Number(form.maxMembers),
    ...(onDemand
      ? {
          onDemand: {
            minIdle: Number(form.minIdle),
            maxPods: Number(form.maxPods),
            maxSize:
              maxCpu === null && maxMemory === null
                ? null
                : {
                    cpu: maxCpu ?? 64,
                    memoryMib: maxMemory === null ? 262_144 : Math.round(maxMemory * MIB_PER_GIB),
                    ephemeralMib: form.maxDiskGib.trim() ? mibOf(form.maxDiskGib) : 0
                  },
            // Any heavy field turns it on; CPU and RAM left empty take the default pod's.
            heavySize:
              heavyCpu === null && heavyMemory === null && heavyDisk === null
                ? null
                : {
                    cpu: heavyCpu ?? Number(form.cpu),
                    memoryMib: mibOf(heavyMemory === null ? form.memoryGib : form.heavyMemoryGib),
                    ephemeralMib: heavyDisk === null ? 0 : mibOf(form.heavyDiskGib)
                  },
            totalCpu: optionalNumber(form.totalCpu),
            totalMemoryMib: totalMemory === null ? null : Math.round(totalMemory * MIB_PER_GIB),
            idleTimeoutMinutes: Number(form.idleTimeoutMinutes)
          }
        }
      : {}),
    memberMaxWorkers: agents === '' || agents.toLowerCase() === 'auto' ? null : Number(agents),
    labels,
    trust: form.trust,
    size: {
      cpu: Number(form.cpu),
      memoryMib: Math.round(Number(form.memoryGib) * MIB_PER_GIB),
      ephemeralMib: form.diskGib.trim() ? mibOf(form.diskGib) : 0
    },
    image: form.image.trim(),
    namespace: form.namespace.trim() || name,
    persistentStorage: form.persistentStorage,
    storageClass: form.persistentStorage ? form.storageClass.trim() || null : null,
    storageGib: form.persistentStorage ? Number(form.storageGib) : 20,
    ...(onDemand && form.persistentStorage ? { volumeOnRetire: form.volumeOnRetire } : {})
  })
  if (!parsed.success) {
    const path = parsed.error.issues[0]?.path ?? []
    // Nested on-demand settings name their own field (minIdle, maxPods, ...).
    return { ok: false, field: String((path[0] === 'onDemand' ? path[1] : path[0]) ?? 'pool') }
  }
  return { ok: true, pool: parsed.data }
}
