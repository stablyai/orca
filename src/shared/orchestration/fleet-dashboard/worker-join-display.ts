import type { JoinLinkSummary, JoinablePoolDetails } from '../worker-join/worker-join-contract'
import { WORKER_JOIN_ERROR_CODES } from '../worker-join/worker-join-methods'
import type { FleetTranslate } from './fleet-dashboard-text'
import { onDemandSettings, poolMode } from '../worker-join/pool-on-demand-settings'

/** The machine reads the link from stdin, so it never lands in shell history or `ps`. */
export const WORKER_JOIN_COMMAND = 'orca join'

const LINK_PREFIX = 'orca://join?code='
/** The code opens with the JSON header ({"v":1,"kind":...), never with the secret. */
const VISIBLE_CODE_CHARS = 6

/** What a join link shows on screen: its scheme and a few header characters, never the secret. */
export function maskWorkerJoinLink(link: string): string {
  if (!link.startsWith(LINK_PREFIX)) {
    return '••••••••'
  }
  return `${LINK_PREFIX}${link.slice(LINK_PREFIX.length, LINK_PREFIX.length + VISIBLE_CODE_CHARS)}••••••••`
}

export const JOIN_LINK_TTL_CHOICES_SECONDS = [15 * 60, 60 * 60, 4 * 60 * 60, 24 * 60 * 60] as const

export function joinLinkTtlLabel(t: FleetTranslate, seconds: number): string {
  return seconds < 3600
    ? t('fleet.join.ttlMinutes', '{{n}} minutes', { n: Math.round(seconds / 60) })
    : seconds === 3600
      ? t('fleet.join.ttlHour', '1 hour')
      : t('fleet.join.ttlHours', '{{n}} hours', { n: Math.round(seconds / 3600) })
}

/** "expires 14:05", "no expiry", "revoked", "expired". */
export function joinLinkStateLabel(
  t: FleetTranslate,
  link: JoinLinkSummary,
  nowMs: number
): string {
  if (link.revokedAt) {
    return t('fleet.join.revoked', 'revoked')
  }
  if (!link.expiresAt) {
    return t('fleet.join.noExpiry', 'no expiry')
  }
  const at = Date.parse(link.expiresAt)
  if (Number.isFinite(at) && at <= nowMs) {
    return t('fleet.join.expired', 'expired')
  }
  return t('fleet.join.expires', 'expires {{at}}', { at: new Date(at).toLocaleString() })
}

/** "1 of 1 used" for host links, "3 joined" for pool links (the pool's seats cap them). */
export function joinLinkUsesLabel(t: FleetTranslate, link: JoinLinkSummary): string {
  return link.maxUses === null
    ? t('fleet.join.joined', '{{n}} joined', { n: link.uses })
    : t('fleet.join.usedOf', '{{n}} of {{max}} used', { n: link.uses, max: link.maxUses })
}

export function joinLinkIsActive(link: JoinLinkSummary, nowMs: number): boolean {
  if (link.revokedAt || (link.maxUses !== null && link.uses >= link.maxUses)) {
    return false
  }
  return !link.expiresAt || Date.parse(link.expiresAt) > nowMs
}

/** Copy-paste text of a joinable pool for a person or a deploy tool; holds no secret. */
export function joinablePoolDetailsText(details: JoinablePoolDetails): string {
  const { pool, coordinator } = details
  return [
    `pool: ${pool.name}`,
    `coordinator: ${coordinator.addresses.join(', ')}`,
    `port: ${coordinator.port}`,
    `coordinatorPublicKey: ${coordinator.publicKeyB64}`,
    `namespace: ${pool.namespace}`,
    `image: ${pool.image}`,
    `members: ${details.members} of ${pool.maxMembers}`,
    `agentsPerPod: ${pool.memberMaxWorkers ?? 'no limit'}`,
    `cpu: ${pool.size.cpu}`,
    `memoryMib: ${pool.size.memoryMib}`,
    ...(pool.size.ephemeralMib > 0 ? [`ephemeralMib: ${pool.size.ephemeralMib}`] : []),
    pool.persistentStorage === false
      ? 'storage: temporary'
      : `storage: ${pool.storageGib}Gi${pool.storageClass ? ` (${pool.storageClass})` : ''}`,
    ...onDemandLines(details)
  ].join('\n')
}

/** An on-demand pool's settings, manager, pods (with size) and queue, as plain lines. */
function onDemandLines(details: JoinablePoolDetails): string[] {
  if (poolMode(details.pool) !== 'on-demand') {
    return []
  }
  const settings = onDemandSettings(details.pool)
  const manager = details.manager ?? null
  const counts = manager?.counts
  return [
    'mode: on-demand',
    `minIdle: ${settings.minIdle}`,
    `maxPods: ${settings.maxPods}`,
    `idleTimeoutMinutes: ${settings.idleTimeoutMinutes}`,
    `manager: ${manager?.connected ? 'connected' : 'not joined'}${manager?.lastError ? ` (${manager.lastError})` : ''}`,
    ...(counts
      ? [
          `pods: ${counts.busy} busy, ${counts.idle} idle, ${counts.starting} starting, max ${counts.max}`,
          `queued: ${counts.queued}`
        ]
      : []),
    ...(manager?.pods ?? []).map(
      (pod) =>
        `- ${pod.name}: ${pod.size.cpu} CPU, ${pod.size.memoryMib} MiB, ${pod.slots ? `${pod.agents ?? 0}/${pod.slots} agents, ` : ''}${pod.state}${pod.problem ? ` (${pod.problem})` : ''}`
    ),
    ...(details.needsHelmUpgrade?.length
      ? [`needsHelmUpgrade: ${details.needsHelmUpgrade.join(', ')}`]
      : [])
  ]
}

/** The pool row's value: seats for a fixed pool; busy / idle / starting of max for an on-demand one,
 *  or that its manager has not joined yet. */
export function joinablePoolRowValue(t: FleetTranslate, details: JoinablePoolDetails): string {
  if (poolMode(details.pool) !== 'on-demand') {
    return t('fleet.host.workersOf', '{{n}} of {{max}}', {
      n: details.members,
      max: details.pool.maxMembers
    })
  }
  if (!details.manager?.connected) {
    return t('fleet.join.ondemand.waitingManager', 'Waiting for its manager to join')
  }
  const counts = details.manager?.counts ?? {
    busy: 0,
    idle: 0,
    starting: 0,
    max: onDemandSettings(details.pool).maxPods,
    queued: 0
  }
  const short = t(
    'fleet.join.ondemand.short',
    '{{busy}} busy · {{idle}} idle · {{starting}} starting / {{max}}',
    counts
  )
  const live = (details.manager?.pods ?? []).filter((pod) => pod.state !== 'failed' && pod.slots)
  if (live.length === 0) {
    return short
  }
  const slots = live.reduce((sum, pod) => sum + (pod.slots ?? 0), 0)
  const used = live.reduce((sum, pod) => sum + (pod.agents ?? 0), 0)
  return `${short} · ${t('fleet.join.ondemand.agentsShort', '{{used}}/{{slots}} agents', { used, slots })}`
}

/** Every pool the coordinator has, as desktop Fleet counts them: its host pools and joinable pools. */
export function fleetPoolCount(
  hostPools: readonly unknown[] | null | undefined,
  joinablePools: readonly unknown[] | null | undefined
): number {
  return (hostPools?.length ?? 0) + (joinablePools?.length ?? 0)
}

/** The coordinator's refusal codes in words; anything else keeps its own message. */
export function workerJoinFailureText(
  t: FleetTranslate,
  code: string | null,
  message: string
): string {
  if (code === WORKER_JOIN_ERROR_CODES.poolFull) {
    return t('fleet.join.error.poolFull', 'The pool has no free seat.')
  }
  if (code === WORKER_JOIN_ERROR_CODES.poolUnknown) {
    return t('fleet.join.error.poolUnknown', 'That pool no longer exists.')
  }
  if (code === WORKER_JOIN_ERROR_CODES.publicAddress) {
    return t(
      'fleet.join.error.publicAddress',
      'The coordinator has only a public address. Workers join over a private network.'
    )
  }
  return message
}
