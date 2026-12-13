// GitHub pull request refs on bot items: `owner/repo#n` and the links that name one.
/** A PR ref as people write it: `owner/repo#41230`. */
export function parseBotItemPrRef(value: string): { repo: string; number: number } | null {
  const match = /^([\w.-]+\/[\w.-]+)#(\d+)$/.exec(value.trim())
  return match ? { repo: match[1]!, number: Number(match[2]) } : null
}

export function botItemPrUrl(ref: string): string | null {
  const parsed = parseBotItemPrRef(ref)
  return parsed ? `https://github.com/${parsed.repo}/pull/${parsed.number}` : null
}

/** `owner/repo#n` for a GitHub pull request URL; null for anything else. */
export function botItemPrRefOfUrl(url: string): string | null {
  const match = /^https?:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)(?:[/?#].*)?$/i.exec(
    url.trim()
  )
  return match ? `${match[1]}#${match[2]}` : null
}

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
