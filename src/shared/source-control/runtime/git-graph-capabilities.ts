export const GIT_HISTORY_REFS_CAPABILITY = 'git.history-refs.v1' as const
export const GIT_GRAPH_TAB_CAPABILITY = 'layout.git-graph-tab.v1' as const
export const GIT_COMMIT_ACTIONS_CAPABILITY = 'git.commit-actions.v1' as const
// Hosts whose git.history answers `currentRefOnly` with one short read.
export const GIT_CURRENT_REF_CAPABILITY = 'git.history.current-ref.v1' as const
export const GIT_BLAME_CAPABILITY = 'git.blame.v1' as const
// Older hosts compare a submodule file with the commit its parent records, not the submodule's own HEAD.
export const GIT_DIFF_SUBMODULE_HEAD_CAPABILITY = 'git.diff-submodule-head.v1' as const
