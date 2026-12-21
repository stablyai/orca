export type QuiboOrgSummary = {
  id: string
  name: string
  initials: string
  engineUrl: string
  online: boolean
  needsYouCount: number
  openTasksCount: number
  runningAgentsCount: number
  error: string | null
}

export type QuiboEngineTicket = {
  id: string
  number: number
  cardId: string
  title: string
  body: string
  status: string
  reason: string | null
  workflowName: string | null
  updatedAt: string
}

export type QuiboApprovalItem = {
  id: string
  ticketId: string
  cardId: string
  ticketTitle: string
  kind: string
  summary: string
  createdAt: string
  status: string
  canDecide: boolean
}

export type QuiboAgentClaim = {
  ticketId: string
  cardId: string
  ticketTitle: string
  machineId: string
  machineName: string
  role: string | null
  claimedAt: string
  expiresAt: string
  status: string
}

export type QuiboMachineSummary = {
  id: string
  name: string
  runAgents: boolean
  lastSeenAt: string | null
  online: boolean
}

export type QuiboProjectSummary = {
  id: string
  name: string
  branch: string | null
  liveSessions: number
}

export type QuiboOrgSnapshot = {
  org: QuiboOrgSummary
  online: boolean
  error: string | null
  actorKind: string | null
  notionConnected: boolean
  notionDataSourceName: string | null
  tickets: QuiboEngineTicket[]
  approvals: QuiboApprovalItem[]
  claims: QuiboAgentClaim[]
  machines: QuiboMachineSummary[]
  projects: QuiboProjectSummary[]
  syncedAt: string
}

export type QuiboTopProcess = {
  pid: number
  command: string
  cpuPercent: number
  memPercent: number
}

export type QuiboMachineHealth = {
  hostname: string
  address: string | null
  cpuPercent: number
  memoryUsedGb: number
  memoryTotalGb: number
  memoryFreeGb: number
  memoryFreePercent: number
  workerSlotsActive: number
  workerSlotsMax: number
  engineOnline: boolean
  notionConnected: boolean
  loadAvg1m?: number
  loadAvg5m?: number
  loadAvg15m?: number
  uptimeSeconds?: number
  diskUsedGb?: number
  diskTotalGb?: number
  diskFreeGb?: number
  swapUsedGb?: number
  swapTotalGb?: number
  topProcesses?: QuiboTopProcess[]
}

export type QuiboActionResult = {
  ok: boolean
  error?: string
}
