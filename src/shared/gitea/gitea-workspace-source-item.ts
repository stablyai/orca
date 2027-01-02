import type { TaskSourceContext } from '../work-items/task-source-context'
import type { GiteaWorkItem } from './gitea-types'

/** A Gitea issue or PR stamped with the repo that answered and the task source that reads it. */
export type SmartWorkspaceGiteaItem = GiteaWorkItem & {
  repoId: string
  sourceContext: TaskSourceContext | null
}
