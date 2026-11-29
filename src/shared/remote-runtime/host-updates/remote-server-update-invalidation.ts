/** Thrown by a check's or update's transport once that work no longer owns the server's entry. */
export const REMOTE_SERVER_UPDATE_SUPERSEDED = 'remote_update_superseded'

/** The work was superseded or main refused its pairing: waiting and retrying would act for another pairing. */
export function isRemoteServerUpdateInvalidated(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.message === REMOTE_SERVER_UPDATE_SUPERSEDED ||
      error.name === 'RuntimeConnectionChangedBeforeSendError' ||
      ('code' in error && error.code === 'runtime_environment_changed'))
  )
}
