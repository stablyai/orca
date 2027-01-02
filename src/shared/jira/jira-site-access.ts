import type { JiraSite, JiraSiteSelection } from './jira-types'

/** True when Jira refused every site the selection reads; 'all' keeps working while one site does. */
export function isJiraAccessRefused(
  sites: readonly Pick<JiraSite, 'id' | 'accessRefused'>[],
  selection: JiraSiteSelection | null | undefined
): boolean {
  const read = selection === 'all' ? sites : sites.filter((site) => site.id === selection)
  return read.length > 0 && read.every((site) => site.accessRefused === true)
}
