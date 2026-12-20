export type GitCloneProgress = { phase: string; percent: number }
export type CloneProgressUpdate = GitCloneProgress | { stage: 'adding' }
