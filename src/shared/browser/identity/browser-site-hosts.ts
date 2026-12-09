// Chase's sign-in script sends any Electron UA to its "System Requirements" page, including in
// Chase's own iframes, so its frames rewrite headers wherever they are embedded.
const CHROME_SHAPED_PAGE_AND_FRAME_DOMAINS = ['chase.com']
// Coupang, Danawa and SSG answer a top-level Electron request UA with a 403 bot-block page. Their
// iframes (e.g. Coupang Partners ads) on other sites must not turn on the profile's header listener.
const CHROME_SHAPED_TOP_LEVEL_ONLY_DOMAINS = ['coupang.com', 'danawa.com', 'ssg.com']
// Teams' server sends Electron request UAs to a blank page; its page script accepts them.
const TEAMS_HOSTS = new Set(['teams.microsoft.com', 'teams.live.com', 'teams.cloud.microsoft'])

function matchesDomain(hostname: string, domains: readonly string[]): boolean {
  return domains.some((domain) => hostname === domain || hostname.endsWith(`.${domain}`))
}

/** `hostname` is lowercase. */
export function isChromeShapedSiteHost(hostname: string): boolean {
  return (
    matchesDomain(hostname, CHROME_SHAPED_PAGE_AND_FRAME_DOMAINS) ||
    matchesDomain(hostname, CHROME_SHAPED_TOP_LEVEL_ONLY_DOMAINS)
  )
}

export function isTeamsHost(hostname: string): boolean {
  return TEAMS_HOSTS.has(hostname)
}

/** Sites whose requests may get a header rewrite in an embedded frame. */
export function isHeaderRewriteSiteHost(hostname: string): boolean {
  return isTeamsHost(hostname) || matchesDomain(hostname, CHROME_SHAPED_PAGE_AND_FRAME_DOMAINS)
}
