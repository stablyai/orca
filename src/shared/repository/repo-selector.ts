/** Prefix raw repo IDs with `id:` so runtime selectors never collide with a repo display name or path. */
export function toRuntimeRepoIdSelector(repoId: string): string {
  return repoId.startsWith('id:') ? repoId : `id:${repoId}`
}
