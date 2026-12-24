import type { PairingOffer } from '../pairing/mobile-relay-pairing-offer'
import type { PersistedRuntimeEnvironment } from '../host-catalog/runtime-environments'
import { classifyRemotePairingHostname } from '../pairing/remote-pairing-address'
import { RuntimeEnvironmentStoreError } from './runtime-environment-store-records'

export function explicitRuntimeEnvironmentId(selector: string): string | undefined {
  return selector.startsWith('id:') ? selector.slice(3) : undefined
}

export function getPairingConnectionDependency(
  dependency: 'ssh-tunnel' | undefined,
  offer: PairingOffer
): { connectionDependency?: 'ssh-tunnel' } {
  if (!dependency) {
    return {}
  }
  try {
    const endpoint = new URL(offer.endpoint)
    return classifyRemotePairingHostname(endpoint.hostname) === 'loopback'
      ? { connectionDependency: dependency }
      : {}
  } catch {
    return {}
  }
}

export function resolveEnvironmentFromStore<T extends PersistedRuntimeEnvironment>(
  store: { environments: T[] },
  selector: string
): T {
  const explicitId = explicitRuntimeEnvironmentId(selector)
  const byId = store.environments.find((entry) => entry.id === (explicitId ?? selector))
  if (byId) {
    return byId
  }
  const matches =
    explicitId === undefined ? store.environments.filter((entry) => entry.name === selector) : []
  if (matches.length === 1) {
    return matches[0]!
  }
  if (matches.length > 1) {
    throw new RuntimeEnvironmentStoreError(
      'invalid_argument',
      `Environment name "${selector}" is ambiguous; use the environment id.`
    )
  }
  throw new RuntimeEnvironmentStoreError('invalid_argument', `Unknown environment: ${selector}`)
}
