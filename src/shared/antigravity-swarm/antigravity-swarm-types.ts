// Shared domain models for Antigravity Swarm inspection across Native Chat, Bot Chat,
// Terminal (`agy` TUI), remote hosts, and mobile.

export type {
  AntigravitySwarmFrameMimeType,
  AntigravitySwarmMemberTranscriptResult,
  AntigravitySwarmMessagesResult,
  AntigravitySwarmReadError,
  AntigravitySwarmReadFrameError,
  AntigravitySwarmReadFrameResult,
  AntigravitySwarmReadResult,
  AntigravitySwarmStreamEvent
} from './antigravity-swarm-rpc-types'

export type SwarmTarget =
  | { kind: 'session'; sessionId: string }
  | { kind: 'terminal'; paneKey: string; conversationId?: string }

export type SwarmSourceAnchor = {
  backend: string
  swarmId: string
  db: string
  isLocal: boolean
}

export type SwarmMemberStatus = 'working' | 'waiting' | 'stopped' | 'killed'

export type SwarmMemberFailure = { kind: 'quota' | 'error'; text: string }

export type SwarmMemberOwner = { label: string; kind: 'HUMAN' | 'AGENT' | '' }

export type SwarmMember = {
  name: string
  conversationId: string
  model: string
  appliedModel?: string
  desiredModel?: string
  role: string
  wakeMode: string
  phase?: string
  desiredState?: string
  status: SwarmMemberStatus
  waitSince: number
  lastReadSeq: number
  unread: number
  lastNudgedSeq: number
  lastParkBlockedSeq: number
  killed: boolean
  steps: number
  activity: string
  activityKind: 'tool' | 'thinking' | ''
  background?: boolean
  replied: boolean
  replyAsk: string
  approvalPending?: boolean
  narrator: boolean
  roleWorker: boolean
  failure: SwarmMemberFailure | null
  transcriptMtime: number
  workspaceMode?: string
  workspace?: string
  branch?: string
  posts: number
  lastPostSeq: number
  lastPostTime: string
  lastPostTs: number | null
  channels?: string[]
  owner?: SwarmMemberOwner | null
  updatedAt?: string
}

export type SwarmSystemAttentionKind = 'quota' | 'error' | 'stuck' | 'approval'

export type SwarmAttentionItem = {
  id: string
  kind: SwarmSystemAttentionKind
  member: string
  conversationId: string
  text: string
  detail: string
  since?: number
}

export type SwarmBoardControlOpKind = 'create' | 'archive' | 'subscribe' | 'unsubscribe'

export type SwarmBoardControlOp = {
  op: SwarmBoardControlOpKind
  channel: string
  topic?: string
  members?: string[]
  prev?: Record<string, string[] | null>
  next?: Record<string, string[] | null>
}

export type SwarmBoardChannel = {
  name: string
  topic: string
  createdBy: string
  archived: boolean
}

export type SwarmBoardMessage = {
  seq: number
  agent: string
  text: string
  time: string
  ts: number | null
  mentions: string[]
  all: boolean
  channel?: string
  control?: SwarmBoardControlOp
  channelMentions?: string[]
  viaChannel?: string[]
}

export type SwarmScreenshotRef = { path: string; seq: number; caption: string }

export type SwarmPlanGoal = { title: string; line: string }

export type SwarmPlanThread = { id: string; title: string; goal: string; tasks: string[] }

export type SwarmPlan = {
  goal: SwarmPlanGoal | null
  tasks: Record<string, string>
  threads: SwarmPlanThread[]
}

export type SwarmViewAttentionKind =
  | 'decision'
  | 'failure'
  | 'review'
  | 'stuck'
  | 'quota'
  | 'error'
  | 'fyi'

export type SwarmViewSeverity = 'high' | 'med' | 'low'

export type SwarmViewWorkstreamState =
  | 'active'
  | 'blocked'
  | 'review'
  | 'queued'
  | 'done'
  | 'failed'

export type SwarmViewRef =
  | { seq: number; unverified: boolean }
  | { member: string; unverified: boolean }

export type SwarmViewAction =
  | { type: 'open_conv'; target: string; label: string }
  | { type: 'board_post'; target: number; label: string }
  | { type: 'url'; target: string; label: string }
  | { type: 'file'; target: string; label: string }

export type SwarmViewAttentionItem = {
  id: string
  kind: SwarmViewAttentionKind
  severity: SwarmViewSeverity
  title: string
  why: string
  refs: SwarmViewRef[]
  uncited: boolean
  actions: SwarmViewAction[]
}

export type SwarmViewWorkstream = {
  id: string
  title: string
  owners: string[]
  state: SwarmViewWorkstreamState
  note: string
  refs: SwarmViewRef[]
  uncited: boolean
  actions: SwarmViewAction[]
}

export type SwarmViewTextItem = {
  id: string
  text: string
  refs: SwarmViewRef[]
  uncited: boolean
  actions: SwarmViewAction[]
}

export type SwarmViewPhase = { label: string; index: number; total: number }

export type SwarmViewFeedbackAck = { throughSeq: number; text: string }

export type SwarmViewThread = {
  id: string
  title: string
  goal: string
  now: string
  workstreams: string[]
  attention: string[]
}

export type SwarmViewReelFrame = { path: string; seq: number; caption: string }

export type SwarmView = {
  version: number
  asOfSeq: number
  updatedAt: string
  headline: string
  goal: SwarmPlanGoal | null
  runningSummary: string
  phase: SwarmViewPhase | null
  attention: SwarmViewAttentionItem[]
  workstreams: SwarmViewWorkstream[]
  threads: SwarmViewThread[]
  now: Record<string, string>
  milestones: SwarmViewTextItem[]
  risks: SwarmViewTextItem[]
  reel: { frames: SwarmViewReelFrame[] } | null
  feedbackAck: SwarmViewFeedbackAck | null
}

export type SwarmNarratorState = 'absent' | 'killed' | 'paused' | 'waiting' | 'working'

export type SwarmNarratorStatus = {
  name: string
  conversationId: string
  state: SwarmNarratorState
  reason: string
  detail: string
  lastReadSeq: number
  transcriptMtime: number
}

export type SwarmGraphEdge = {
  from: string
  to: string
  count: number
  direct: number
  viaAll: number
}

export type SwarmRawFiles = { members: string; board: string; view: string; plan: string }

export type SwarmSnapshot = {
  id: string
  title: string
  sourceAnchor: SwarmSourceAnchor
  etag: string
  rosterKey: string
  head: number
  members: SwarmMember[]
  messages: SwarmBoardMessage[]
  messagesOffset: number
  totalMessages: number
  nonControlCount: number
  firstPostTs: number | null
  channels: SwarmBoardChannel[]
  channelCounts?: Record<string, number>
  edges: SwarmGraphEdge[]
  narrator: SwarmNarratorStatus | null
  narratorState: SwarmNarratorState
  view: SwarmView | null
  viewError: '' | 'invalid' | 'too_large'
  viewMtime: number
  plan: SwarmPlan | null
  frames: SwarmScreenshotRef[]
  systemAttention: SwarmAttentionItem[]
}

export type SwarmDelta = {
  since: number
  head: number
  etag: string
  rosterKey: string
  members: SwarmMember[]
  messages: SwarmBoardMessage[]
  totalMessages: number
  nonControlCount: number
  edges: SwarmGraphEdge[]
  narrator: SwarmNarratorStatus | null
  narratorState: SwarmNarratorState
  view: SwarmView | null
  viewError: '' | 'invalid' | 'too_large'
  viewMtime: number
  plan: SwarmPlan | null
  frames: SwarmScreenshotRef[]
  systemAttention: SwarmAttentionItem[]
}

export type SwarmMemberTranscriptEntry = {
  stepIndex: number
  type: string
  status: string
  summary: string
  text?: string
  thinking?: string
  toolNames?: string[]
  error?: string
}
