import type { RuntimeStatus } from '../session-graph/runtime-session-contracts'
import { AGENT_SESSION_BACKGROUND_TASK_STOP_CAPABILITY } from '../../agent-session/capabilities/agent-session-runtime-capabilities'
import { REMOTE_SERVER_UPDATE_CAPABILITY } from '../host-catalog/remote-server-update'
import { MIN_COMPATIBLE_RUNTIME_SERVER_VERSION, RUNTIME_PROTOCOL_VERSION } from './protocol-version'

/** The oldest server the desktop app, Orca Web and the CLI accept. */
// Not v1.4.224 or later yet: a server Orca installs over SSH or in WSL (v1.4.224, v1.4.228) must pass this gate before Orca can update it.
export const OLDEST_ACCEPTED_SERVER = 'v1.4.200'

export type RuntimeCompatVerdict =
  | {
      kind: 'ok'
      clientProtocolVersion: number
      serverProtocolVersion: number
    }
  | {
      kind: 'blocked'
      reason: 'client-too-old' | 'server-too-old'
      clientProtocolVersion: number
      serverProtocolVersion: number
      requiredClientProtocolVersion?: number
      requiredServerProtocolVersion?: number
      /** The old server takes updates from a paired app that has a server build. */
      updatableFromHere?: boolean
    }

export function evaluateRuntimeStatusCompat(status: Partial<RuntimeStatus>): RuntimeCompatVerdict {
  const isSupportedRelease = !isOlderThanOldestAccepted(status)
  const verdict = evaluateRuntimeCompat({
    clientProtocolVersion: RUNTIME_PROTOCOL_VERSION,
    minCompatibleServerProtocolVersion: MIN_COMPATIBLE_RUNTIME_SERVER_VERSION,
    serverProtocolVersion: isSupportedRelease
      ? (status.runtimeProtocolVersion ??
        status.protocolVersion ??
        MIN_COMPATIBLE_RUNTIME_SERVER_VERSION)
      : 0,
    serverMinCompatibleClientProtocolVersion:
      status.minCompatibleRuntimeClientVersion ?? status.minCompatibleMobileVersion
  })
  const updatableFromHere =
    verdict.kind === 'blocked' &&
    verdict.reason === 'server-too-old' &&
    status.remoteUpdateSupport?.automatic === true &&
    status.capabilities?.includes(REMOTE_SERVER_UPDATE_CAPABILITY)
  return updatableFromHere ? { ...verdict, updatableFromHere } : verdict
}

/** Protocol numbers can't tell: 3 covers v1.4.5 to today. An incomplete status is never too old. */
function isOlderThanOldestAccepted(status: Partial<RuntimeStatus>): boolean {
  const { capabilities } = status
  if (Array.isArray(capabilities)) {
    // Every release from v1.4.3 on lists the first; the second came with v1.4.200.
    return (
      capabilities.includes('runtime.status.compat.v1') &&
      !capabilities.includes(AGENT_SESSION_BACKGROUND_TASK_STOP_CAPABILITY)
    )
  }
  // Servers before v1.4.3 send none of these.
  return [
    status.runtimeProtocolVersion,
    status.minCompatibleRuntimeClientVersion,
    capabilities,
    status.appVersion
  ].every((field) => field === undefined)
}

function evaluateRuntimeCompat(input: {
  clientProtocolVersion: number
  minCompatibleServerProtocolVersion: number
  serverProtocolVersion: number | undefined
  serverMinCompatibleClientProtocolVersion: number | undefined
}): RuntimeCompatVerdict {
  // Missing versions mean protocol 0, giving old servers explicit update refusals before unsupported RPCs.
  const serverProtocolVersion = input.serverProtocolVersion ?? 0
  const requiredClientProtocolVersion = input.serverMinCompatibleClientProtocolVersion ?? 0

  if (input.clientProtocolVersion < requiredClientProtocolVersion) {
    return {
      kind: 'blocked',
      reason: 'client-too-old',
      clientProtocolVersion: input.clientProtocolVersion,
      serverProtocolVersion,
      requiredClientProtocolVersion
    }
  }
  if (serverProtocolVersion < input.minCompatibleServerProtocolVersion) {
    return {
      kind: 'blocked',
      reason: 'server-too-old',
      clientProtocolVersion: input.clientProtocolVersion,
      serverProtocolVersion,
      requiredServerProtocolVersion: input.minCompatibleServerProtocolVersion
    }
  }
  return {
    kind: 'ok',
    clientProtocolVersion: input.clientProtocolVersion,
    serverProtocolVersion
  }
}

export function describeRuntimeCompatBlock(verdict: RuntimeCompatVerdict, server: string): string {
  if (verdict.kind === 'ok') {
    return 'Runtime client and server are compatible.'
  }
  if (verdict.reason === 'client-too-old') {
    return `This Orca client is too old for the selected server. Update Orca on this machine. Client protocol ${verdict.clientProtocolVersion}, server requires client protocol ${verdict.requiredClientProtocolVersion}.`
  }
  return `This app needs Orca ${OLDEST_ACCEPTED_SERVER} or newer on ${server}. On that computer, open orca.dev/download, install Orca over the old version and restart it. Until then, anything running there keeps running.`
}
