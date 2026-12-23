import type { z } from 'zod'
import type {
  QuiboActionResultSchema,
  QuiboAgentClaimSchema,
  QuiboApprovalItemSchema,
  QuiboEngineTicketSchema,
  QuiboEvalsReportSchema,
  QuiboFailureReportSchema,
  QuiboMachineHealthSchema,
  QuiboMachineSummarySchema,
  QuiboOrgDirectorySchema,
  QuiboOrgSnapshotSchema,
  QuiboOrgSummarySchema,
  QuiboProjectSummarySchema,
  QuiboTicketEvaluationSchema,
  QuiboTicketOutcomesSchema,
  QuiboTopProcessSchema,
  QuiboUsageReportSchema
} from './control-room-schemas'
import type { QuiboTicketFactsSchema } from './ticket-facts-schema'

export type QuiboOrgSummary = z.infer<typeof QuiboOrgSummarySchema>
export type QuiboEngineTicket = z.infer<typeof QuiboEngineTicketSchema>
export type QuiboTicketFacts = z.infer<typeof QuiboTicketFactsSchema>
export type QuiboTicketEvaluation = z.infer<typeof QuiboTicketEvaluationSchema>
export type QuiboApprovalItem = z.infer<typeof QuiboApprovalItemSchema>
export type QuiboAgentClaim = z.infer<typeof QuiboAgentClaimSchema>
export type QuiboMachineSummary = z.infer<typeof QuiboMachineSummarySchema>
export type QuiboProjectSummary = z.infer<typeof QuiboProjectSummarySchema>
export type QuiboOrgSnapshot = z.infer<typeof QuiboOrgSnapshotSchema>
export type QuiboTopProcess = z.infer<typeof QuiboTopProcessSchema>
export type QuiboMachineHealth = z.infer<typeof QuiboMachineHealthSchema>
export type QuiboActionResult = z.infer<typeof QuiboActionResultSchema>
export type QuiboOrgDirectory = z.infer<typeof QuiboOrgDirectorySchema>
export type QuiboFailureReport = z.infer<typeof QuiboFailureReportSchema>
export type QuiboRepeatedFailure = Extract<
  QuiboFailureReport,
  { status: 'ready' }
>['failures'][number]
export type QuiboUsageReport = z.infer<typeof QuiboUsageReportSchema>
export type QuiboUsageReady = Extract<QuiboUsageReport, { status: 'ready' }>
export type QuiboUsageGrouping = 'ticket' | 'agent' | 'model' | 'week'
export type QuiboUsageGroup = QuiboUsageReady[QuiboUsageGrouping][number]
export type QuiboEvalsReport = z.infer<typeof QuiboEvalsReportSchema>
export type QuiboTicketOutcome = z.infer<typeof QuiboTicketOutcomesSchema>[number]
