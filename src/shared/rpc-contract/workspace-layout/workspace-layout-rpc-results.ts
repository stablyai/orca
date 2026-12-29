import type { NewerDaemonReopenResult } from '../../terminal/daemon/newer-daemon-hold'
import type { LayoutApplyReply } from '../../workspace-layout/workspace-layout-command-types'

export type WorkspaceLayoutRpcResults = {
  'layout.apply': LayoutApplyReply
  'layout.reopenHeldPanes': NewerDaemonReopenResult
}
