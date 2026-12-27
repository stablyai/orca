import type { DashboardCardReview } from './dashboard-snapshot'

export type DashboardReviewFilter = DashboardCardReview['state'] | 'none'

export type DashboardFilters = {
  projects: string[]
  workspaceStatuses: string[]
  reviewStates: DashboardReviewFilter[]
}
