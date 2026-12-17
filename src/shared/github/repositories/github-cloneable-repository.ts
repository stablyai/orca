export type GitHubCloneableRepository = {
  fullName: string
  description: string | null
  isPrivate: boolean
  isFork: boolean
  pushedAt: string | null
  cloneUrl: string
}

export type GitHubCloneableRepositoryListing =
  | { ok: true; repositories: GitHubCloneableRepository[] }
  /** unsupported: this client cannot reach gh (web); unavailable: gh failed or is signed out. */
  | { ok: false; reason: 'unavailable' | 'unsupported' }

export type GitHubCloneableRepositoryQuery = {
  /** Empty lists the viewer's own repositories; otherwise searches GitHub. */
  query?: string
}
