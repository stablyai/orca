export function hasWorkerDoneLifecycleVerdict(result: unknown): boolean {
  if (!result || typeof result !== 'object' || !('lifecycle' in result)) {
    return false
  }
  const lifecycle = (result as { lifecycle?: unknown }).lifecycle
  if (!lifecycle || typeof lifecycle !== 'object') {
    return false
  }
  const action = (lifecycle as { action?: unknown }).action
  if ('relay' in result) {
    const authority = (lifecycle as { authority?: unknown }).authority
    return (
      (authority === 'run_home' || authority === 'worker_server_legacy') &&
      (action === 'completed' || action === 'failed' || action === 'rejected')
    )
  }
  if (action === 'settled') {
    const outcome = (lifecycle as { outcome?: unknown }).outcome
    return outcome === 'succeeded' || outcome === 'failed'
  }
  return action === 'completed' || action === 'failed' || action === 'rejected'
}
