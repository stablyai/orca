export type GitCommitIdentityErrorCode =
  | 'git_commit_identity_invalid_input'
  | 'git_commit_identity_config_value_missing'
  | 'git_commit_identity_folder'
  | 'git_commit_identity_wrong_host'
  | 'git_commit_identity_not_root'
  | 'git_commit_identity_config_path'
  | 'git_commit_identity_config_link_changed'
  | 'git_commit_identity_read_failed'
  | 'git_commit_identity_write_failed'

export class GitCommitIdentityError extends Error {
  constructor(
    readonly code: GitCommitIdentityErrorCode,
    message: string,
    readonly data?: { key?: 'user.name' | 'user.email'; detail?: string }
  ) {
    super(message)
    this.name = 'GitCommitIdentityError'
  }
}
