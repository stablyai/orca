import { TEAMS_ID_PATTERN, type ConnectorBotTeamsCompany } from '../connector-bot-teams-contract'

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

// The app's page in the admin center and in Teams, named by its id in the company's catalog alone.
const APP_PAGES: Partial<Record<ConnectorBotTeamsCompany['state'], string>> = {
  review: 'https://admin.teams.microsoft.com/policies/manage-apps/',
  published: 'https://teams.microsoft.com/l/app/'
}

/** The page where the state's next step is done, as a teammate may have it: written anew from its checked
 *  parts, so nothing of the owner's comes along. `origins` are where our own cloud may be returned to. */
export function publicTeamsPage(
  value: string,
  { state, companyId }: Pick<ConnectorBotTeamsCompany, 'state' | 'companyId'>,
  origins: readonly string[]
): string | null {
  const page = APP_PAGES[state]
  if (page) {
    return value.startsWith(page) && TEAMS_ID_PATTERN.test(value.slice(page.length)) ? value : null
  }
  const url = URL.parse(value)
  const allow = `https://login.microsoftonline.com/${companyId}/adminconsent`
  if (
    state !== 'consent' ||
    !TEAMS_ID_PATTERN.test(companyId) ||
    url?.href !== `${allow}${url?.search}` ||
    [...url.searchParams.keys()].sort().join() !== 'client_id,redirect_uri'
  ) {
    return null
  }
  const app = url.searchParams.get('client_id') ?? ''
  const back = URL.parse(url.searchParams.get('redirect_uri') ?? '')?.href
  const ours = origins.map((origin) => `${origin}/teams/allowed`).find((own) => own === back)
  return ours && TEAMS_ID_PATTERN.test(app)
    ? `${allow}?${new URLSearchParams({ client_id: app, redirect_uri: ours })}`
    : null
}
