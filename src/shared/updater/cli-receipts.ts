import type { AgentCliUpdateAgent } from '../agent-launch/installation/agent-cli-update'

export type CliReceipt = {
  id: string
  key: string
  aliases: string[]
  requestId: string
  retryOfRequestId?: string
  pendingRetry: boolean
  agent: AgentCliUpdateAgent
  targetVersion: string
  previousVersion?: string
  outcome: 'failed' | 'succeeded' | 'pending' | 'interrupted'
  failure?: 'verification' | 'install'
  disabled: 'pending' | 'offline' | 'denied' | 'unavailable' | 'stale' | null
}
export type CliInbox = { muted: boolean; rows: CliReceipt[]; announcements: CliReceipt[] }
