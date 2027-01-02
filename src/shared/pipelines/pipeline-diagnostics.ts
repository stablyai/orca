import type { PipelineDiagnostic } from './pipeline-schema'

export function boundPipelineDiagnostics(
  diagnostics: readonly PipelineDiagnostic[],
  limit = 32
): PipelineDiagnostic[] {
  const bounded = diagnostics.slice(0, Math.max(1, limit)).map(({ path, message }) => ({
    path: path.slice(0, 512),
    message: message.slice(0, 512)
  }))
  if (diagnostics.length > bounded.length) {
    bounded[bounded.length - 1] = { path: '$', message: 'Additional diagnostics omitted' }
  }
  return bounded
}
