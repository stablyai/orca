import { stripAnsiEscapeSequences } from '../../terminal/protocol/escape/ansi-escape-sequences'
import { toSafeDisplayLine } from '../../text/display-text-safety'
import { isPlainRecord } from '../../validation/plain-record'

export type WorkerSelection = { model?: string; effort?: string }
export type WorkerRuntime = WorkerSelection & { source: 'admitted' }
export type WorkerSettings = {
  requested?: WorkerSelection
  configured?: WorkerSelection
  runtime?: WorkerRuntime
}
export type WorkerRouting = {
  requestedAgent?: string
  effectiveAgent?: string
  rewritten: boolean
  reason?: string
}

export function workerSelection(
  value: unknown,
  omit?: WorkerSelection
): WorkerSelection | undefined {
  if (!isPlainRecord(value)) {
    return undefined
  }
  const { model, effort } = value
  const selection: WorkerSelection = {}
  if (
    typeof model === 'string' &&
    model !== omit?.model &&
    /^[a-zA-Z0-9_./:@#+[\]-]{1,256}$/.test(model)
  ) {
    selection.model = model
  }
  if (
    typeof effort === 'string' &&
    effort !== omit?.effort &&
    /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(effort)
  ) {
    selection.effort = effort
  }
  return selection.model || selection.effort ? selection : undefined
}

export function workerSettings(startOptions: unknown): WorkerSettings | undefined {
  if (!isPlainRecord(startOptions)) {
    return undefined
  }
  const launch = isPlainRecord(startOptions.launch) ? startOptions.launch : {}
  const configured = workerSelection(launch.effective)
  const requested = workerSelection(launch.requested, configured)
  const runtime = startOptions.runtime
  const ran =
    isPlainRecord(runtime) && runtime.source === 'admitted' ? workerSelection(runtime) : undefined
  if (!configured && !requested && !ran) {
    return undefined
  }
  return { requested, configured, runtime: ran ? { source: 'admitted', ...ran } : undefined }
}

function safeAgentLabel(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined
  }
  const safe = toSafeDisplayLine(stripAnsiEscapeSequences(value))
  return safe && safe.length <= 128 ? safe : undefined
}

function safeRoutingReason(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined
  }
  const safe = toSafeDisplayLine(stripAnsiEscapeSequences(value))
  return safe ? safe.slice(0, 500) : undefined
}

export function launchRouting(launch: unknown): WorkerRouting | undefined {
  if (!isPlainRecord(launch)) {
    return undefined
  }
  const requestedAgent = isPlainRecord(launch.requested)
    ? safeAgentLabel(launch.requested.agent)
    : undefined
  const effectiveAgent = isPlainRecord(launch.effective)
    ? safeAgentLabel(launch.effective.agent)
    : undefined
  const routingRecord = isPlainRecord(launch.routing) ? launch.routing : undefined
  const reason = safeRoutingReason(routingRecord?.reason)
  const agentChanged =
    routingRecord?.agentRewritten !== false &&
    Boolean(requestedAgent && effectiveAgent && requestedAgent !== effectiveAgent)
  const rewritten = routingRecord?.rewritten === true || agentChanged
  if (!rewritten && !reason) {
    return undefined
  }
  return {
    ...(agentChanged ? { requestedAgent } : {}),
    ...(effectiveAgent ? { effectiveAgent } : {}),
    rewritten,
    ...(reason ? { reason } : {})
  }
}

export function workerRouting(startOptions: unknown): WorkerRouting | undefined {
  return isPlainRecord(startOptions) ? launchRouting(startOptions.launch) : undefined
}

export function formatWorkerLaunchRouting(launch: unknown): string | undefined {
  const routing = launchRouting(launch)
  if (!routing) {
    return undefined
  }
  const suffix = routing.reason ? ` (${routing.reason})` : ''
  if (routing.requestedAgent && routing.effectiveAgent) {
    return `Routing: ${routing.requestedAgent} -> ${routing.effectiveAgent}${suffix}`
  }
  if (routing.rewritten && routing.effectiveAgent) {
    const routingRecord =
      isPlainRecord(launch) && isPlainRecord(launch.routing) ? launch.routing : undefined
    const requestedHadAgent =
      isPlainRecord(launch) &&
      isPlainRecord(launch.requested) &&
      typeof launch.requested.agent === 'string' &&
      launch.requested.agent.trim().length > 0
    return routingRecord?.agentRewritten === false || requestedHadAgent
      ? `Routing: ${routing.effectiveAgent} (launch preferences rewritten${routing.reason ? `; ${routing.reason}` : ''})`
      : `Routing: ${routing.effectiveAgent}${suffix}`
  }
  if (routing.rewritten) {
    return `Routing: launch preferences rewritten${suffix}`
  }
  return routing.reason ? `Routing: ${routing.reason}` : undefined
}
