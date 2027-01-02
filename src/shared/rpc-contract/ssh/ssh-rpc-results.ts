import type { SshConnectionState, SshTargetSummary } from '../../remote-runtime/ssh/ssh-types'
import type { FilesystemPathFlavor } from '../../file-access/filesystem-path-flavor'
import type {
  SshEditableTarget,
  SshEditableTargetAddResult
} from '../../remote-runtime/ssh/ssh-target-management'

import type { PhoneSshOutput, PhoneSshView } from './phone-ssh'

export type SshRpcResults = {
  'phoneSsh.run': PhoneSshOutput
  'phoneSsh.control': PhoneSshView
  'ssh.addTarget': SshEditableTargetAddResult
  'ssh.browseDir': {
    entries: { name: string; isDirectory: boolean }[]
    resolvedPath: string
    pathFlavor: FilesystemPathFlavor
  }
  'ssh.connect': { state: SshConnectionState | null }
  'ssh.getState': { state: SshConnectionState | null }
  'ssh.listEditableTargets': { targets: SshEditableTarget[] }
  'ssh.listRemovedTargetLabels': { labels: Record<string, string> }
  'ssh.listTargetSummaries': { targets: SshTargetSummary[] }
  'ssh.listTargets': { targets: SshTargetSummary[] }
}
