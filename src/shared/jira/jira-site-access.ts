import type { JiraSite, JiraSiteSelection } from './jira-types'

type SiteAccess = Pick<JiraSite, 'id' | 'accessRefused'>

/** True when Jira refused every site the selection reads; 'all' keeps working while one site does. */
export function isJiraAccessRefused(
  sites: readonly SiteAccess[],
  selection: JiraSiteSelection | null | undefined
): boolean {
  const read = selection === 'all' ? sites : sites.filter((site) => site.id === selection)
  return read.length > 0 && read.every((site) => site.accessRefused === true)
}

/** False when Jira refused every saved login: `connected` stays true so they can still be tested or removed. */
export function hasUsableJiraAccess({
  connected,
  sites = []
}: {
  connected?: boolean
  sites?: readonly SiteAccess[]
}): boolean {
  return connected === true && !isJiraAccessRefused(sites, 'all')
}
