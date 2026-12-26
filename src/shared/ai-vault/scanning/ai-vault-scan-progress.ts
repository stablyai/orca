import type { AiVaultAgent, AiVaultSession } from '../contracts/ai-vault-types'

/** One agent's history as counted while its folders and databases are listed. */
export type AiVaultScanAgentProgress = {
  agent: AiVaultAgent
  /** Distinct files: a hard link or a linked folder reaching the same file counts once. */
  files: number
  /** SQLite stores holding this agent's sessions. */
  databases: number
  /** A folder or database of this agent is still being listed. */
  walking: boolean
  /** Absent until the scan freezes its candidate workload. */
  read?: AiVaultScanReadingProgress
}

/** Terminal candidate outcomes; skipped candidates needed no parser invocation. */
export type AiVaultScanReadingProgress = { done: number; total: number; skipped?: number }

/** The scanner process's view of the scan it is running. */
export type AiVaultScanWork = {
  stage: 'finding' | 'reading'
  agents: AiVaultScanAgentProgress[]
  /** Fixed candidate workload; settled work is done + skipped. */
  read: AiVaultScanReadingProgress
  /** Transcript bytes this scan read from disk (parses and scope cwd probes); cache hits add none. */
  contentBytesRead: number
}

/** One local Session History scan entry, as main pushes it to windows. */
export type AiVaultScanProgress = Omit<AiVaultScanWork, 'stage'> & {
  scanId: string
  stage: AiVaultScanWork['stage'] | 'finished'
  startedAt: number
  settledAt: number | null
}

export type AiVaultScanProgressUpdate = {
  scanKey: string
  progress: AiVaultScanProgress | null
}

export type AiVaultScanPartialSessionsUpdate = {
  scanKey: string
  scanId: string
  sessions: AiVaultSession[]
}

export const AI_VAULT_SCAN_PROGRESS_CHANNEL = 'aiVault:scanProgress'
export const AI_VAULT_SCAN_PARTIAL_SESSIONS_CHANNEL = 'aiVault:scanPartialSessions'
