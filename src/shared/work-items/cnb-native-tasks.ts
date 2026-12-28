export type CnbKind = 'issues' | 'pulls'
export const cnbSections = [
  'list',
  'detail',
  'comments',
  'commits',
  'files',
  'reviews',
  'reviewComments',
  'checks',
  'builds'
] as const
export type CnbSection = (typeof cnbSections)[number]
export const cnbActions = [
  'create',
  'edit',
  'comment',
  'editComment',
  'removeReviewers',
  'addAssignees',
  'removeAssignees',
  'lineReview',
  'labels',
  'assignees',
  'reviewers',
  'review',
  'merge',
  'close',
  'reopen'
] as const
export type CnbAction = (typeof cnbActions)[number]
export type CnbTaskRequest = {
  mode: 'config' | 'configure' | 'scopes' | 'read' | 'preview' | 'confirm' | 'releasePending'
  repo?: string
  kind?: CnbKind
  number?: string
  reviewId?: string
  section?: CnbSection
  page?: number
  state?: 'open' | 'closed' | 'all'
  search?: string
  action?: CnbAction
  fields?: Record<string, string>
  pendingId?: string
  stamp?: string
  requestId?: string
}
export type CnbTaskRow = {
  number: string
  title: string
  state: string
  body?: string
  author?: string
  updated?: string
  labels?: string
  assignees?: string
  head?: string
  base?: string
  sha?: string
  merge?: string
  reviewers?: string
}
export type CnbDetailTarget = {
  repo: string
  kind: CnbKind
  item: CnbTaskRow
  initialSection: 'detail' | 'checks'
}
export type CnbTaskResult = {
  repo?: string
  protected?: boolean
  hasToken?: boolean
  nativeVersion?: number
  rows?: CnbTaskRow[]
  more?: boolean
  entries?: {
    id?: string
    path?: string
    title: string
    body: string
    state?: string
    logUrl?: string
    duration?: string
  }[]
  checkSummary?: { state: string; sha: string }
  scopes?: string[]
  pendingId?: string
  message?: string
  preview?: string
  stamp?: string
}
