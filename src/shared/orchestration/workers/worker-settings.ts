export type WorkerSelection = { model?: string; effort?: string }
export type WorkerRuntime = WorkerSelection & { source: 'admitted' }
export type WorkerSettings = {
  requested?: WorkerSelection
  configured?: WorkerSelection
  runtime?: WorkerRuntime
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function workerSelection(
  value: unknown,
  omit?: WorkerSelection
): WorkerSelection | undefined {
  if (!isRecord(value)) {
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

export function workerServiceTier(startOptions: unknown): string | undefined {
  if (!isRecord(startOptions) || !isRecord(startOptions.launch)) {
    return undefined
  }
  const { effective } = startOptions.launch
  const tier = isRecord(effective) ? effective.serviceTier : undefined
  return typeof tier === 'string' && /^[a-z][a-z0-9_-]{0,63}$/.test(tier) ? tier : undefined
}

export function workerSettings(startOptions: unknown): WorkerSettings | undefined {
  if (!isRecord(startOptions)) {
    return undefined
  }
  const launch = isRecord(startOptions.launch) ? startOptions.launch : {}
  const configured = workerSelection(launch.effective)
  const requested = workerSelection(launch.requested, configured)
  const runtime = startOptions.runtime
  const ran =
    isRecord(runtime) && runtime.source === 'admitted' ? workerSelection(runtime) : undefined
  if (!configured && !requested && !ran) {
    return undefined
  }
  return { requested, configured, runtime: ran ? { source: 'admitted', ...ran } : undefined }
}
