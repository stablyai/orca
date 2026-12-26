// Gitea / Forgejo Actions: the workflow runs for a PR's head commit.

export type GiteaActionStatus =
  | 'success'
  | 'failure'
  | 'cancelled'
  | 'skipped'
  | 'running'
  | 'pending'

export type GiteaActionJob = {
  id: number
  runId: number
  name: string
  status: GiteaActionStatus
  htmlUrl?: string
}

export type GiteaActionRun = {
  id: number
  title: string
  /** The workflow file, e.g. `.gitea/workflows/ci.yml`. */
  workflow?: string
  status: GiteaActionStatus
  htmlUrl?: string
  jobs: GiteaActionJob[]
}

/** `available: false` when the server has no Actions API (older Gitea, or Actions disabled). */
export type GiteaActionRunsResult =
  | { available: true; runs: GiteaActionRun[] }
  | { available: false; runs: [] }

export type GiteaJobLogResult =
  | { ok: true; log: string; truncated: boolean }
  | { ok: false; error: string }
