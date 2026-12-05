export type GitCommitPerson = { name: string; email: string }

export type GitCommitIdentityPreview =
  | { status: 'ready'; author: GitCommitPerson; committer: GitCommitPerson }
  | { status: 'missing' }
  | { status: 'unavailable' }
