import {
  formatOrcaSessionAddress,
  isOrcaSessionId,
  type OrcaSessionId
} from '../agent-session/identity/orca-session-address'

// Older link handlers treat underscores in a scheme as a relative path. A URN stays inert.
const PREFIX = 'urn:orca:session:'

export function botItemSessionRef(id: OrcaSessionId): string {
  return `${PREFIX}${id}`
}

export function botItemSessionAddress(ref: string) {
  if (!ref.startsWith(PREFIX)) {
    return null
  }
  const id = ref.slice(PREFIX.length)
  return isOrcaSessionId(id) ? formatOrcaSessionAddress(id) : null
}
