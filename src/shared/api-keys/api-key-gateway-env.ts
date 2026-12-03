/**
 * What a program's environment gets for a key instead of its value (`orca keys run`, a bot's launch):
 * `<ENVNAME>` holds a placeholder, so SDKs that require the variable start, and `<ENVNAME>_BASE_URL`
 * holds Orca's local gateway address standing for `https://<the key's first host>`. A request sent
 * there leaves Orca with the real key in the key's own header or query parameter; the placeholder
 * anywhere else goes out as it is and opens nothing.
 *
 * The address is `http://127.0.0.1:<port>/<grant token>/<host>`, no trailing slash; any other host on
 * the key's list can replace `<host>`. The token lets whoever holds it use the key through Orca, never
 * see it, until the grant ends. Same-user processes can read another process's environment (`ps -E`),
 * so they can read the token too, as they could read Orca's own runtime credentials.
 */
export const API_KEY_GATEWAY_URL_SUFFIX = '_BASE_URL'

export function apiKeyGatewayUrlEnvName(envName: string): string {
  return `${envName}${API_KEY_GATEWAY_URL_SUFFIX}`
}

/** Says where to send requests, so a program that sends it straight to the API learns why it failed. */
export function apiKeyPlaceholder(envName: string): string {
  return `orca-placeholder-send-through-${apiKeyGatewayUrlEnvName(envName)}`
}
