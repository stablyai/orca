/** `ultracode` is absent where nothing set or reported it. */
export type WorkerSelection = { model?: string; effort?: string; ultracode?: boolean }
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
  const { model } = value
  // Chats keep Ultracode at xhigh as one effort choice; a worker's settings name the two apart.
  const effort = value.effort === 'ultracode' ? 'xhigh' : value.effort
  const ultracode = value.effort === 'ultracode' ? 'true' : String(value.ultracode)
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
  if ((ultracode === 'true' || ultracode === 'false') && ultracode !== String(omit?.ultracode)) {
    selection.ultracode = ultracode === 'true'
  }
  return Object.keys(selection).length > 0 ? selection : undefined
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
