import type { FleetEvent, FleetHost, CoordinatorReplicaStatus } from './fleet-dashboard-contract'
import type { FleetWorkerEntry } from './fleet-worker-groups'

/** The desktop's and the phone's translate: the same keys live in both catalogs. */
export type FleetTranslate = (
  key: string,
  fallback: string,
  vars?: Record<string, string | number>
) => string

/** live/suspect/away/left/lost; without a lease, the workers it runs (a Run its server owns), else no work. */
export function fleetHostStateLabel(
  t: FleetTranslate,
  host: Pick<FleetHost, 'leaseState' | 'workers'>
): string {
  switch (host.leaseState) {
    case 'live':
      return t('fleet.state.live', 'Live')
    case 'suspect':
      return t('fleet.state.suspect', 'Not answering')
    case 'away':
      return t('fleet.state.away', 'Away')
    case 'left':
      return t('fleet.state.left', 'Left')
    case 'lost':
      return t('fleet.state.lost', 'Lost')
    case null:
      break
  }
  // No lease, or a row from a coordinator that leaves it and its workers out.
  const running = Array.isArray(host.workers) ? host.workers.length : 0
  if (running === 1) {
    return t('fleet.state.workerRunning', '1 worker running')
  }
  return running > 1
    ? t('fleet.state.workersRunning', '{{n}} workers running', { n: running })
    : t('fleet.state.noPlaced', 'No placed workers')
}

/** A pool manager's state: its tunnel when the join list is read, else its lease; it runs no workers. */
export function fleetPoolManagerState(
  t: FleetTranslate,
  entry: Pick<FleetWorkerEntry, 'host' | 'joined'>
): string | null {
  if (entry.joined) {
    return entry.joined.connected
      ? t('fleet.join.workers.connected', 'connected')
      : t('fleet.join.workers.offline', 'not connected')
  }
  return entry.host.leaseState ? fleetHostStateLabel(t, entry.host) : null
}

/** When the host was last heard from: its lease probe or its latest facts, whichever is newer (an
 *  idle live host is not probed, so its lease alone goes stale while its facts keep coming). */
export function fleetHostLastSeenAt(host: Pick<FleetHost, 'lease' | 'facts'>): string | null {
  const seen = [host.lease?.lastSeenAt, host.facts?.observedAt].filter(
    (iso): iso is string => typeof iso === 'string' && Number.isFinite(Date.parse(iso))
  )
  return seen.reduce<string | null>(
    (latest, iso) => (latest === null || Date.parse(iso) > Date.parse(latest) ? iso : latest),
    null
  )
}

/** "4 s ago", "12 min ago", "3 h ago", "2 d ago"; null input is "not available". */
export function fleetAge(t: FleetTranslate, iso: string | null | undefined, nowMs: number): string {
  if (!iso) {
    return t('fleet.notAvailable', 'not available')
  }
  const seconds = Math.max(0, Math.round((nowMs - Date.parse(iso)) / 1000))
  if (!Number.isFinite(seconds)) {
    return t('fleet.notAvailable', 'not available')
  }
  if (seconds < 60) {
    return t('fleet.age.seconds', '{{n}} s ago', { n: seconds })
  }
  if (seconds < 3600) {
    return t('fleet.age.minutes', '{{n}} min ago', { n: Math.round(seconds / 60) })
  }
  if (seconds < 86_400) {
    return t('fleet.age.hours', '{{n}} h ago', { n: Math.round(seconds / 3600) })
  }
  return t('fleet.age.days', '{{n}} d ago', { n: Math.round(seconds / 86_400) })
}

function awayReason(t: FleetTranslate, reason: string | null | undefined): string {
  switch (reason) {
    case 'notice':
      return t('fleet.reason.sleepNotice', 'sleep notice')
    case 'laptop_silent':
      return t('fleet.reason.silent', 'silent past the grace period')
    case 'owner':
      return t('fleet.reason.owner', 'marked by you')
    case 'pool_suspended':
      return t('fleet.reason.poolSuspended', 'pool member suspended')
    case 'evidence_gone':
      return t('fleet.reason.evidenceGone', 'its pod or volume is gone')
    case 'user_confirmed':
      return t('fleet.reason.userConfirmed', 'confirmed lost by you')
    case 'away_ttl':
      return t('fleet.reason.awayTtl', 'away too long')
    case null:
    case undefined:
      return ''
    default:
      return reason
  }
}

/** Why the host is in its state, when the coordinator recorded one. */
export function fleetHostStateReason(t: FleetTranslate, host: FleetHost): string | null {
  if (host.leaseState === 'away') {
    return awayReason(t, host.lease?.awayReason) || null
  }
  if (host.leaseState === 'lost') {
    return awayReason(t, host.lease?.lostReason) || null
  }
  if (host.room?.full) {
    return t('fleet.host.full', 'full, takes no new work ({{reason}})', { reason: host.room.full })
  }
  return null
}

export function fleetCoordinatorLabel(
  t: FleetTranslate,
  status: CoordinatorReplicaStatus,
  nowMs: number
): string {
  if (status.mode === 'basic') {
    return t('fleet.coordinator.basic', 'Basic mode: one coordinator, no standby')
  }
  if (status.mode === 'unavailable') {
    return t('fleet.coordinator.unavailable', 'HA on; its status is not available now')
  }
  return t(
    'fleet.coordinator.ha',
    'HA: leader {{leader}} since {{since}}; last takeover {{takeover}}; replica lag {{lag}}',
    {
      leader: status.leader ?? t('fleet.notAvailable', 'not available'),
      since: fleetAge(t, status.leaderSince, nowMs),
      takeover: fleetAge(t, status.lastTakeoverAt, nowMs),
      lag:
        status.replicaLagMs === null
          ? t('fleet.notAvailable', 'not available')
          : `${(status.replicaLagMs / 1000).toFixed(1)} s`
    }
  )
}

/** One line per event, from its ids, names and reason only. */
export function fleetEventText(t: FleetTranslate, event: FleetEvent): string {
  const name = event.name ?? event.environmentId ?? t('fleet.coordinator.self', 'this coordinator')
  const reason = event.reason ? awayReason(t, event.reason) : ''
  const here = t('fleet.coordinator.self', 'this coordinator')
  switch (event.kind) {
    case 'host_suspect':
      return t('fleet.event.hostSuspect', '{{name}} stopped answering', { name })
    case 'host_live':
      return t('fleet.event.hostLive', '{{name}} answers again', { name })
    case 'host_away':
      return t('fleet.event.hostAway', '{{name}} went away ({{reason}})', { name, reason })
    case 'host_woke':
      return t('fleet.event.hostWoke', '{{name}} woke up', { name })
    case 'host_restarted':
      return t('fleet.event.hostRestarted', '{{name}} restarted', { name })
    case 'host_lost':
      return t('fleet.event.hostLost', '{{name}} lost ({{reason}})', { name, reason })
    case 'host_left':
      return t('fleet.event.hostLeft', '{{name}} left the fleet', { name })
    case 'host_removed':
      return event.fencedWorkers
        ? t(
            'fleet.event.hostRemovedFenced',
            '{{name}} was removed; {{count}} workers on it were stopped',
            { name, count: event.fencedWorkers }
          )
        : t('fleet.event.hostRemoved', '{{name}} was removed', { name })
    case 'host_drain_started':
      return t('fleet.event.drainStarted', 'Draining {{name}}', { name })
    case 'host_drain_ended':
      return t('fleet.event.drainEnded', '{{name}} takes work again', { name })
    case 'worker_moved':
    case 'worker_resumed':
      return fleetMoveText(t, event, here)
    case 'worker_move_failed':
      return t('fleet.event.queuedMoveFailed', 'A queued move to {{to}} did not run: {{reason}}', {
        to: event.toName ?? here,
        reason
      })
    case 'pool_member_created':
      return t('fleet.event.poolGrew', 'Pool {{pool}} grew: {{name}}', {
        pool: event.pool ?? '',
        name
      })
    case 'pool_member_suspended':
      return t('fleet.event.poolSuspended', 'Pool {{pool}}: {{name}} suspended', {
        pool: event.pool ?? '',
        name
      })
    case 'pool_member_resumed':
      return t('fleet.event.poolResumed', 'Pool {{pool}}: {{name}} resumed', {
        pool: event.pool ?? '',
        name
      })
    case 'pool_member_removed':
      return t('fleet.event.poolRemoved', 'Pool {{pool}}: {{name}} removed', {
        pool: event.pool ?? '',
        name
      })
    case 'pool_member_failed':
      return t('fleet.event.poolFailed', 'Pool {{pool}}: {{name}} failed', {
        pool: event.pool ?? '',
        name
      })
    case 'start_queued':
      return t('fleet.event.startQueued', 'A start is waiting: {{reason}}', { reason })
    case 'start_blocked':
      return t('fleet.event.startBlocked', 'A start was refused: {{reason}}', { reason })
    case 'commits_shared':
      return t('fleet.event.commitsShared', 'Commits shared from {{from}} to {{to}}: {{what}}', {
        from: event.fromName ?? here,
        to: event.toName ?? here,
        what: event.reason ?? ''
      })
    case 'files_sent':
      return t('fleet.event.filesSent', 'Files sent from {{from}} to {{to}}: {{what}}', {
        from: event.fromName ?? here,
        to: event.toName ?? here,
        what: event.reason ?? ''
      })
    case 'space_reclaimed':
      return t('fleet.event.spaceReclaimed', 'Space freed on {{name}}: {{reason}}', {
        name,
        reason
      })
  }
}

function fleetMoveText(t: FleetTranslate, event: FleetEvent, here: string): string {
  const from = event.fromName ?? here
  const to = event.toName ?? here
  if (event.turn === null || event.turn === undefined) {
    return t('fleet.event.movedFresh', 'A worker moved from {{from}} to {{to}} and started over', {
      from,
      to
    })
  }
  return event.kind === 'worker_resumed'
    ? t('fleet.event.resumed', 'A worker resumed on {{to}} (was on {{from}}) from turn {{turn}}', {
        from,
        to,
        turn: event.turn
      })
    : t('fleet.event.moved', 'A worker moved from {{from}} to {{to}}, resumed from turn {{turn}}', {
        from,
        to,
        turn: event.turn
      })
}

/** What a person picks for a host: how its agents sign in. `none` is no choice, only the state of a
 *  host nobody approved yet (it takes no work). */
export const FLEET_TRUST_CHOICES = ['restricted', 'owner'] as const

/** A trust tier as people see it: how agents sign in there, and what that hands the host. */
export function fleetTrustChoice(
  t: FleetTranslate,
  tier: 'owner' | 'restricted' | 'none'
): { label: string; help: string } {
  switch (tier) {
    case 'owner':
      return {
        label: t('fleet.trustDialog.coordinatorLogins', 'Logins from coordinator'),
        help: t(
          'fleet.trustDialog.coordinatorLoginsHelp',
          'This coordinator lends its Claude and Codex logins to every agent it starts there. Full access.'
        )
      }
    case 'restricted':
      return {
        label: t('fleet.trustDialog.systemLogin', 'Worker system login'),
        help: t(
          'fleet.trustDialog.systemLoginHelp',
          'Agents run on this coordinator’s selected Claude or Codex account through its credential gateway and follow your switches; the login never leaves this coordinator. Without the gateway they use the login signed in on that host.'
        )
      }
    case 'none':
      return {
        label: t('fleet.trustDialog.notApproved', 'Not approved yet'),
        help: t(
          'fleet.trustDialog.notApprovedHelp',
          'Not approved yet: choose how agents sign in. It takes no work until then.'
        )
      }
  }
}
