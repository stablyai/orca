/** What one window draws of one workspace: all of it, none of it, or these group ids. */
export type WorkspaceWindowShare = 'all' | 'none' | ReadonlySet<string>

export function isGroupShare(share: WorkspaceWindowShare): share is ReadonlySet<string> {
  return typeof share !== 'string'
}
