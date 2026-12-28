import type { SshConnectionState, SshTargetSummary } from '../../remote-runtime/ssh/ssh-types'

export type SshRpcResults = {
  'ssh.connect': { state: SshConnectionState | null }
  'ssh.getState': { state: SshConnectionState | null }
  'ssh.listRemovedTargetLabels': { labels: Record<string, string> }
  'ssh.listTargetSummaries': { targets: SshTargetSummary[] }
  'ssh.listTargets': { targets: SshTargetSummary[] }
}
