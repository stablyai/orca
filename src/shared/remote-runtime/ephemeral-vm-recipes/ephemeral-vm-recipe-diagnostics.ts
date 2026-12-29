import { parsePairingCode } from '../pairing/pairing'
import { classifyRemotePairingHostname } from '../pairing/remote-pairing-address'

import {
  getEphemeralVmRecipeResultConnection,
  type EphemeralVmRecipeResult,
  type JsonValue
} from './ephemeral-vm-recipes'

export type EphemeralVmRecipeResultWarning = {
  id: string
  message: string
  remediation?: string
}

export function getEphemeralVmRecipeResultWarnings(
  result: EphemeralVmRecipeResult
): EphemeralVmRecipeResultWarning[] {
  const connection = getEphemeralVmRecipeResultConnection(result)
  if (connection.type !== 'orca-server') {
    return []
  }
  const pairing = parsePairingCode(connection.pairingCode)
  if (!pairing) {
    return []
  }
  const warnings: EphemeralVmRecipeResultWarning[] = []
  if (isPublicInsecureWebSocketEndpoint(pairing.endpoint)) {
    warnings.push({
      id: 'recipe.result.endpoint.public_ws',
      message: `Recipe pairing endpoint uses insecure public ws:// transport: ${pairing.endpoint}`,
      remediation: 'Use wss://, a private network, or an authenticated tunnel for public endpoints.'
    })
  }
  return warnings
}

function isPublicInsecureWebSocketEndpoint(endpoint: string): boolean {
  let parsed: URL
  try {
    parsed = new URL(endpoint)
  } catch {
    return false
  }
  if (parsed.protocol !== 'ws:') {
    return false
  }
  // The classifier reports mDNS names as public.
  if (/\.local\.?$/.test(parsed.hostname)) {
    return false
  }
  const kind = classifyRemotePairingHostname(parsed.hostname)
  return kind === 'public' || kind === 'custom'
}

function redactJsonObject(value: Record<string, JsonValue>): Record<string, JsonValue> {
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [
      key,
      isSecretKey(key) ? '[redacted]' : redactJsonValue(entry)
    ])
  )
}

function redactJsonValue(value: JsonValue): JsonValue {
  if (Array.isArray(value)) {
    return value.map(redactJsonValue)
  }
  if (value && typeof value === 'object') {
    return redactJsonObject(value)
  }
  return value
}

function isSecretKey(key: string): boolean {
  return /token|secret|password|api[-_]?key|access[-_]?key|private[-_]?key/i.test(key)
}
