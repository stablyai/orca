import type { Automation } from '../automation-definition'
import type { AutomationRun } from '../history/automation-run'
import { getRepoExecutionHostId } from '../../execution-host/execution-host'
import type { Repo } from '../../repository/repo-types'
import type { AutomationWorkspaceProvenance } from '../../worktree/types'

/** A host's cap on a client label's name snapshots. */
export const CLIENT_PROVENANCE_SNAPSHOT_MAX = 1024

type AutomationProvenanceRun = Pick<AutomationRun, 'id' | 'title' | 'runContext'>

export function buildAutomationWorkspaceProvenance(
  automation: Automation,
  run: AutomationProvenanceRun,
  repo: Pick<Repo, 'connectionId' | 'executionHostId'>,
  createdAt = Date.now()
): AutomationWorkspaceProvenance {
  return {
    kind: 'created-by-automation',
    automationId: automation.id,
    automationNameSnapshot: automation.name,
    automationRunId: run.id,
    automationRunTitleSnapshot: run.title,
    createdAt,
    executionTargetType: automation.executionTargetType,
    executionTargetId: automation.executionTargetId,
    projectId:
      run.runContext?.projectId ?? automation.runContext?.projectId ?? automation.projectId,
    ...(run.runContext?.repoId
      ? { repoId: run.runContext.repoId }
      : automation.runContext?.repoId
        ? { repoId: automation.runContext.repoId }
        : {}),
    hostId: run.runContext?.hostId ?? automation.runContext?.hostId ?? getRepoExecutionHostId(repo)
  }
}
