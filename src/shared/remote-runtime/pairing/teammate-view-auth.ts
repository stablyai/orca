// A connection that acts in a teammate's workspace of a shared agent names whose in its auth
// (`teammateView`), for the whole connection: a teammate's share device names the person (its share
// names the agent), and an owner's own paired device names the agent too (`botId`). Hosts without
// BOTS_SHARE_TEAMMATE_VIEWS_CAPABILITY, or BOTS_SHARE_PAIRED_OWNER_VIEWS_CAPABILITY for an owner's
// device, refuse an auth that carries it.

export type TeammateViewAuth = { accountId: string; botId?: string }

const isId = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 128

/** The auth's `teammateView`, exactly `{ accountId }` or `{ accountId, botId }`; null for anything else. */
export function parseTeammateViewAuth(value: unknown): TeammateViewAuth | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null
  }
  const fields = new Map(Object.entries(value))
  const keys = [...fields.keys()].sort().join(',')
  const accountId = fields.get('accountId')
  const botId = fields.get('botId')
  if (keys === 'accountId' && isId(accountId)) {
    return { accountId }
  }
  return keys === 'accountId,botId' && isId(accountId) && isId(botId) ? { accountId, botId } : null
}
