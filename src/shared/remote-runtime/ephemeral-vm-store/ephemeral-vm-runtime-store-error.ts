export class EphemeralVmRuntimeStoreError extends Error {
  constructor(
    readonly code: 'invalid_argument' | 'runtime_error',
    message: string
  ) {
    super(message)
    this.name = 'EphemeralVmRuntimeStoreError'
  }
}

export function unreadableRuntimeStoreError(path: string): EphemeralVmRuntimeStoreError {
  return new EphemeralVmRuntimeStoreError(
    'runtime_error',
    `Could not read Orca ephemeral VM runtimes at ${path}; the file is invalid.`
  )
}
