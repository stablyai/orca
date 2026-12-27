import { toRemoteRuntimeClientErrorLike } from '../remote-runtime/remote-runtime-client-error-classification'

/** A failure's own code, or its class when it has none; never its text, which may hold paths. */
export function wslMoveErrorCode(error: unknown): string | undefined {
  const { code } = toRemoteRuntimeClientErrorLike(error)
  return code ?? (error instanceof Error && error.name !== 'Error' ? error.name : undefined)
}
