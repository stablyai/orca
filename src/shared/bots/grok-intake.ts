export type GrokWeeklyUsage = {
  used_percent: number
  reset_at: string
  updated_at: string
  note?: string
}

export type GrokPlanDraft = {
  request_id: string
  title: string
  summary: string
  details: string
  priority?: string | number
  status: 'pending_owner_approval'
}

export type GrokPlanDraftPage = {
  drafts: GrokPlanDraft[]
  nextCursor: number | null
}

export type GrokIntake = {
  accept: (payload: unknown) => Promise<boolean>
  usage: () => Promise<GrokWeeklyUsage | null>
  drafts: (before?: number) => Promise<GrokPlanDraftPage>
}
