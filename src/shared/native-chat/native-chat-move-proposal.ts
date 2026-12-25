const prefix = '::orca-move{'

/** Only the first line of a reply can propose a destination. Neither paths nor selectors are commands. */
export function readChatMoveProposal(text: string): {
  session: string
  workspace: string
  body: string
} | null {
  if (!text.startsWith(prefix)) {
    return null
  }
  const end = text.slice(0, 8193).indexOf('\n')
  if (end === -1) {
    return null
  }
  try {
    const data: unknown = JSON.parse(text.slice(prefix.length - 1, end))
    if (!data || typeof data !== 'object' || !('session' in data) || !('workspace' in data)) {
      return null
    }
    const { session, workspace } = data
    if (
      Object.keys(data).length !== 2 ||
      typeof session !== 'string' ||
      typeof workspace !== 'string' ||
      !session.trim() ||
      !workspace.trim() ||
      workspace.length > 4093
    ) {
      return null
    }
    const body = text.slice(end + 1).trimStart()
    return body && !body.startsWith(prefix) ? { session, workspace, body } : null
  } catch {
    return null
  }
}
