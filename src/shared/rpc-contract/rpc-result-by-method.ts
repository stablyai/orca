import type { ArtifactRpcResults } from './artifacts/artifact-rpc-results'
import type { GitHubRpcResults } from './github/github-rpc-results'
import type { JiraRpcResults } from './jira/jira-rpc-results'
import type { LinearRpcResults } from './linear/linear-rpc-results'
import type { ProjectRpcResults } from './projects/project-rpc-results'
import type { GitRpcResults } from './source-control/git-rpc-results'
import type { WorkspaceCleanupRpcResults } from './workspace-cleanup/workspace-cleanup-rpc-results'

/**
 * What this version's host answers, checked against its handlers in rpc-result-type-parity.ts.
 * Nothing parses a reply, so an older host may still answer an older shape.
 */
export type RpcResultByMethod = ArtifactRpcResults &
  GitHubRpcResults &
  JiraRpcResults &
  LinearRpcResults &
  ProjectRpcResults &
  GitRpcResults &
  WorkspaceCleanupRpcResults
