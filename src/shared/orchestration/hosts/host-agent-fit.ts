import { COORDINATOR_HOST_ID, type HostLogin, type RegisteredHost } from './host-registry-contract'
import { workerAccountAgentOf } from '../worker-accounts/worker-account-grant'

/** The tiers whose agents may run on this coordinator's accounts (owner: handed a login;
 *  restricted: through its gateway), as worker-account-trust decides at launch. */
export const COORDINATOR_ACCOUNT_TIERS: readonly string[] = ['owner', 'restricted']

/** Whether hosts report this agent's logins; only for these can a shared login be seen. */
export function reportsLogins(agent: string | null | undefined): boolean {
  return workerAccountAgentOf(agent) !== null
}

/** A host with the logins it reported now; null when it could not say. */
export type HostWithLogins = RegisteredHost & { logins: HostLogin[] | null }

function sharesWith(
  host: HostWithLogins,
  own: readonly HostLogin[],
  others: readonly HostWithLogins[],
  coordinatorLogins: readonly HostLogin[] | null
): string | null {
  const keys = new Set(own.map((login) => login.key))
  if (coordinatorLogins?.some((login) => keys.has(login.key))) {
    return COORDINATOR_HOST_ID
  }
  const other = others.find(
    (o) =>
      o.environmentId !== host.environmentId &&
      o.environmentId !== COORDINATOR_HOST_ID &&
      (o.leaseState === null || o.leaseState === 'live') &&
      o.logins?.some((login) => keys.has(login.key))
  )
  return other?.name ?? null
}

/**
 * Why this host cannot run this agent (arch §5.11-3/4): the coordinator uses its own accounts, any
 * other host only a login of its own, and never one another host or the coordinator also uses, as
 * two hosts refreshing one login sign each other out. Null when it can.
 */
export function agentRefusal(
  host: HostWithLogins,
  agent: string,
  all: readonly HostWithLogins[],
  coordinatorLogins: readonly HostLogin[] | null,
  /** The agent runs on one of this coordinator's accounts (handed out or through the gateway), not the host's. */
  viaCoordinatorAccount = false
): string | null {
  if (host.environmentId === COORDINATOR_HOST_ID) {
    return null
  }
  if (viaCoordinatorAccount && !COORDINATOR_ACCOUNT_TIERS.includes(host.trust)) {
    return `may not run agents on this coordinator's accounts (trust ${host.trust})`
  }
  const agents = host.facts?.agents ?? null
  if (agents === null) {
    return `could not say which agent CLIs it has`
  }
  if (!agents.includes(agent)) {
    return `has no ${agent} CLI`
  }
  // Pool members are made fresh by a recipe and hold no logins of their own (the coordinator's
  // gateway serves them); they are never admitted or refused by logins.
  const loginAgent = workerAccountAgentOf(agent)
  if (viaCoordinatorAccount || !loginAgent || host.hostClass === 'ephemeral') {
    return null
  }
  if (host.logins === null) {
    return `did not report its logins`
  }
  const own = host.logins.filter((login) => login.agent === loginAgent)
  if (own.length === 0) {
    return `has no ${loginAgent} login of its own`
  }
  const shared = sharesWith(host, own, all, coordinatorLogins)
  return shared === null ? null : `shares its ${loginAgent} login with ${shared}`
}

/** A host below owner is lent no login, so its agent needs one signed in there; null when it has
 *  one, when the start runs on a coordinator account, or when the host could not say. */
export function missingOwnLoginRefusal(
  host: HostWithLogins,
  agent: string,
  viaCoordinatorAccount: boolean
): string | null {
  const loginAgent = workerAccountAgentOf(agent)
  if (
    viaCoordinatorAccount ||
    host.trust === 'owner' ||
    host.environmentId === COORDINATOR_HOST_ID ||
    host.hostClass === 'ephemeral' ||
    !loginAgent ||
    host.logins === null ||
    host.logins.some((login) => login.agent === loginAgent)
  ) {
    return null
  }
  const name = loginAgent === 'codex' ? 'Codex' : 'Claude'
  return `has no ${name} login: sign it in there, choose "Logins from coordinator" for it in the Fleet view, or run the credential gateway and pass --account selected`
}

/** For a host named directly: only a login it is known to share refuses it. */
export function namedHostLoginRefusal(
  host: HostWithLogins,
  agent: string,
  all: readonly HostWithLogins[],
  coordinatorLogins: readonly HostLogin[] | null
): string | null {
  const loginAgent = workerAccountAgentOf(agent)
  if (!loginAgent || host.logins === null) {
    return null
  }
  const own = host.logins.filter((login) => login.agent === loginAgent)
  const shared = own.length ? sharesWith(host, own, all, coordinatorLogins) : null
  return shared === null ? null : `shares its ${loginAgent} login with ${shared}`
}
