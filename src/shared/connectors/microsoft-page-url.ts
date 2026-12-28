// Microsoft's sign-in and consent, the two admin centers, and Teams itself.
const MICROSOFT_HOSTS: ReadonlySet<string> = new Set([
  'login.microsoftonline.com',
  'admin.teams.microsoft.com',
  'entra.microsoft.com',
  'teams.microsoft.com'
])

/** Whether a page the cloud names for Teams is Microsoft's own: no other one is opened or copied. */
export function isMicrosoftPageUrl(value: string): boolean {
  const url = URL.parse(value)
  return (
    url?.protocol === 'https:' &&
    MICROSOFT_HOSTS.has(url.host) &&
    url.username === '' &&
    url.password === ''
  )
}
