/** What a who-can-ask search looks for: the text without a leading @, as people type a Slack @name or GitHub login. */
export function memberSearchText(query: string): string {
  return query.trim().replace(/^@/, '')
}
