import { TEAMS_ID_PATTERN } from '../connector-bot-teams-contract'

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

/** Whether it is the page where a company's admin allows Orca and carries only what anybody may see: the
 *  company, Orca's app and where it goes back to. A code or a state on it could be the owner's own. */
export function isTeamsAllowPage(value: string, companyId: string): boolean {
  const url = URL.parse(value)
  const back = URL.parse(url?.searchParams.get('redirect_uri') ?? '')
  if (!url || back?.protocol !== 'https:') {
    return false
  }
  const { origin, pathname, searchParams } = url
  return (
    url.href === `${origin}${pathname}${url.search}` &&
    origin === 'https://login.microsoftonline.com' &&
    pathname === `/${companyId}/adminconsent` &&
    [...searchParams.keys()].sort().join() === 'client_id,redirect_uri' &&
    TEAMS_ID_PATTERN.test(searchParams.get('client_id') ?? '') &&
    back.href === `${back.origin}/teams/allowed`
  )
}
