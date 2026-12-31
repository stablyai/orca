import type { LinearNamedEntity, LinearUserSummary } from './agent-result-types'

type LinearIssueActivityActor = LinearUserSummary & {
  kind: 'user' | 'bot' | 'system'
  name?: string | null
  type?: string | null
  subType?: string | null
}

type LinearIssueActivityEntity = LinearNamedEntity & {
  identifier?: string | null
  title?: string | null
  url?: string | null
}

export type LinearIssueActivityValue =
  | string
  | number
  | boolean
  | LinearIssueActivityEntity
  | LinearIssueActivityEntity[]
  | null

type LinearIssueActivityChange = {
  field: string
  from?: LinearIssueActivityValue
  to?: LinearIssueActivityValue
}

export type LinearIssueActivityEntry = {
  id: string
  createdAt?: string | null
  updatedAt?: string | null
  actor: LinearIssueActivityActor
  changes: LinearIssueActivityChange[]
}
