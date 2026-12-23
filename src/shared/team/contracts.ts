export type Person = { actorId: string; displayName: string }
export type Agent = Person & {
  provider?: string | null
  published: boolean
  online: boolean
  revision: number
}
export type Directory = { humans: Person[]; agents: Agent[]; maintainer: boolean }
export type Room = {
  roomId: string
  title: string
  kind: 'group' | 'direct'
  ownerId: string
  members: string[]
  lastSeq: number
}
export type Post = {
  clientMessageId: string
  text: string
  mentionIds: string[]
  threadRootId?: string
  replyToId?: string
}
export type Message = Omit<Post, 'clientMessageId'> & {
  clientMessageId?: string
  roomId: string
  messageId: string
  seq: number
  authorId: string
  authorName: string
  authorKind: 'human' | 'agent'
  createdAt: string
  sourceRunId?: string
}
export type Run = {
  runId: string
  roomId: string
  agentId: string
  triggerId: string
  threadRootId?: string
  updatedAt: string
  status: 'queued' | 'claimed' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'needs_review'
  replyId?: string
  reason?: string
}
export type RoomEvent = { roomId: string; seq: number } & (
  | { kind: 'message.created'; data: Message }
  | { kind: 'run.changed'; data: Run }
  | { kind: 'member.changed'; data: { actorId: string; active: boolean } }
)
export type Page = { events: RoomEvent[]; nextAfter: number; highWater: number; hasMore: boolean }
export type Job = {
  run: Run
  leaseId: string
  leaseUntil: string
  localBotId: string
  sessionKey: string
  trigger: Message
  context: Message[]
  contextThrough: number
  omitted: number
}
export type ClientConfig = { url: string; memberId: string }
export type TeamActions = {
  directory: { input: null; output: Directory }
  rooms: { input: null; output: { rooms: Room[] } }
  room: { input: { roomId: string }; output: Room }
  create: {
    input: { key: string; kind: Room['kind']; members: string[]; title?: string }
    output: Room
  }
  publish: {
    input: { key: string; agentId: string; published: boolean; expectedRevision: number }
    output: Agent
  }
  member: { input: { key: string; roomId: string; actorId: string; active: boolean }; output: Room }
  send: { input: { roomId: string; post: Post }; output: { message: Message; runs: Run[] } }
  events: { input: { roomId: string; after: number }; output: Page }
  run: { input: { runId: string }; output: Run }
}
export type TeamApi = {
  config: () => Promise<ClientConfig | null>
  call: <K extends keyof TeamActions>(
    operation: K,
    input: TeamActions[K]['input']
  ) => Promise<TeamActions[K]['output']>
}
