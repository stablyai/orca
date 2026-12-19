import { LOCAL_EXECUTION_HOST_ID } from '../execution-host/execution-host'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../workspace/identity/floating-workspace-id'
import { workspaceIdentityOf, type ProjectIdentity, type WorkspaceIdentity } from './window-claims'

const FLOATING_TERMINAL_IDENTITY = workspaceIdentityOf(
  LOCAL_EXECUTION_HOST_ID,
  FLOATING_TERMINAL_WORKTREE_ID
)

/** Keep project-window ownership while a row is missing from a transient refresh; the floating terminal keeps only its explicit claim, and confirmed removals are not retained. */
export function retainMissingProjectOwners(
  desired: Map<WorkspaceIdentity, string>,
  previousOwners: ReadonlyMap<WorkspaceIdentity, string> | undefined,
  seenIdentities: ReadonlySet<WorkspaceIdentity>,
  projectOwnerByIdentity: ReadonlyMap<ProjectIdentity, string>,
  confirmedGone?: ReadonlySet<WorkspaceIdentity>
): void {
  const projectWindowKeys = new Set(projectOwnerByIdentity.values())
  for (const [identity, windowKey] of previousOwners ?? []) {
    if (
      identity !== FLOATING_TERMINAL_IDENTITY &&
      !seenIdentities.has(identity) &&
      !desired.has(identity) &&
      !confirmedGone?.has(identity) &&
      projectWindowKeys.has(windowKey)
    ) {
      desired.set(identity, windowKey)
    }
  }
}
