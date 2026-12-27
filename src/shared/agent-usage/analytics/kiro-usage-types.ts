export type KiroUsageScope = 'orca' | 'all'
export type KiroUsageRange = '7d' | '30d' | '90d' | 'all'
export type KiroUsageBreakdownKind = 'model' | 'project'

type KiroUsageTotals = {
  sessions: number
  credits: number | null
}

export type KiroUsageRow = KiroUsageTotals & { key: string; label: string }

export type KiroUsageSnapshot = {
  scanState: {
    enabled: boolean
    isScanning: boolean
    lastScanStartedAt: number | null
    lastScanCompletedAt: number | null
    lastScanError: string | null
    hasAnyKiroData: boolean
  }
  summary: KiroUsageTotals & {
    scope: KiroUsageScope
    range: KiroUsageRange
    rangeStartDay?: string | null
  }
  daily: KiroUsageRow[]
  modelBreakdown: KiroUsageRow[]
  projectBreakdown: KiroUsageRow[]
  recentSessions: KiroUsageRow[]
}
