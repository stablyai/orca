// A shared agent's teammate connection that acts in another teammate's workspace names whose in its
// device-key auth (`teammateView`), for the whole connection. Hosts without
// BOTS_SHARE_TEAMMATE_VIEWS_CAPABILITY refuse an auth that carries it.

export type TeammateViewAuth = { accountId: string }

/** The auth's `teammateView`, exactly `{ accountId }`; null for anything else. */
export function parseTeammateViewAuth(value: unknown): TeammateViewAuth | null {
  const fields = typeof value === 'object' && value !== null ? Object.entries(value) : []
  const [key, accountId] = fields.length === 1 ? fields[0]! : []
  return !Array.isArray(value) &&
    key === 'accountId' &&
    typeof accountId === 'string' &&
    accountId.length > 0 &&
    accountId.length <= 128
    ? { accountId }
    : null
}
