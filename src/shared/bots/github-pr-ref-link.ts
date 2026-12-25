/** `owner/repo#n` from that or from a link to the pull request or any page under it, such as its
 *  /changes tab or one of its commits; null for anything else. */
export function parseGitHubPrRefOrLink(raw: string): string | null {
  const trimmed = raw.trim()
  const match =
    /^([\w.-]+)\/([\w.-]+)#([1-9]\d*)$/.exec(trimmed) ??
    /^(?:https?:\/\/(?:www\.)?github\.com\/)?([\w.-]+)\/([\w.-]+)\/pull\/([1-9]\d*)(?:[/?#].*)?$/i.exec(
      trimmed
    )
  return match ? `${match[1]}/${match[2]}#${match[3]}` : null
}
