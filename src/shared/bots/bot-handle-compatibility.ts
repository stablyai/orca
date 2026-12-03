export const BOT_HANDLE_NEEDS_UPDATE = "Update Orca on this bot's computer to edit its handle."

/** Strict older RPC schemas send only the first Zod issue's message, without its path. */
export function isUnsupportedBotHandleUpdate(error: unknown): boolean {
  return (
    error instanceof Error &&
    'code' in error &&
    error.code === 'invalid_argument' &&
    error.message === 'Unrecognized key: "handle"'
  )
}
