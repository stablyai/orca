import type { LabAgentId } from './lab-contract.ts'

export type LabPlanStep = { text: string; status: 'pending' | 'running' | 'done' }

export type LabQuestion = {
  title: string
  question: string
  multiple?: boolean
  options: { label: string; description: string; preview?: string }[]
}

export type LabFailure = 'overloaded' | 'usage-limit' | 'signed-out' | 'context-full' | 'network'

export type LabToolCall =
  | { tool: 'command'; command: string; description?: string }
  | { tool: 'read'; path: string }
  | { tool: 'search'; pattern: string }
  | { tool: 'web-search'; query: string }
  | { tool: 'mcp'; server: string; name: string; input: Record<string, unknown> }
  | { tool: 'edit'; path: string; before: string; after: string }
  | { tool: 'create'; path: string; content: string }

export type LabToolRun = {
  /** How long it runs at 1x speed. */
  ms?: number
  output?: string
  /** Lines that arrive while it runs, for agents that stream command output. */
  stream?: boolean
  fails?: boolean
  exitCode?: number
}

export type LabWorkerRun = {
  name: string
  prompt: string
  ms?: number
  ends?: 'completed' | 'failed'
  /** What it hands back, or why it failed. */
  result?: string
  /** Outlives the turn that started it. */
  background?: boolean
}

export type LabBackgroundRun = {
  command: string
  description: string
  ms?: number
  ends?: 'completed' | 'failed'
  output?: string
  monitor?: boolean
}

/** What one agent (the main one or a sub-agent) can do while it works. Calls may overlap. */
export type LabWorker = {
  say: (markdown: string) => Promise<void>
  think: (text: string) => Promise<void>
  wait: (ms: number) => Promise<void>
  /** Resolves when the call ends; a failing call does not throw. */
  tool: (call: LabToolCall, run?: LabToolRun) => Promise<void>
}

export type LabTurn = LabWorker & {
  agent: LabAgentId
  /** Absolute path of the throwaway demo repository. */
  workspace: string
  subagent: (run: LabWorkerRun, script?: (worker: LabWorker) => Promise<void>) => Promise<void>
  background: (run: LabBackgroundRun) => Promise<void>
  /** Asks to run the call, runs it if allowed, and says which happened. */
  approve: (call: LabToolCall, run?: LabToolRun) => Promise<boolean>
  ask: (questions: LabQuestion[]) => Promise<string>
  proposePlan: (markdown: string) => Promise<boolean>
  plan: (steps: LabPlanStep[]) => Promise<void>
  goal: (objective: string | null) => Promise<void>
  retry: (attempts: number) => Promise<void>
  compact: () => Promise<void>
  contextUsed: (percent: number) => Promise<void>
  /** Ends the turn with this failure. Never returns. */
  fail: (failure: LabFailure) => Promise<never>
  /** Ends the agent's process on the spot, with whatever it had running. */
  crash: () => Promise<never>
}

export type LabReply = (turn: LabTurn) => Promise<void>

export type LabChat = {
  workspace: string
  agent: LabAgentId
  /** Sends a user message through Orca; resolves when its turn is over. */
  user: (text: string, reply: LabReply, options?: { images?: string[] }) => Promise<void>
  /** A turn the agent starts by itself. */
  wake: (reply: LabReply) => Promise<void>
  /** Runs `script` with no waiting, to build up history quickly. */
  instantly: (script: () => Promise<void>) => Promise<void>
  wait: (ms: number) => Promise<void>
}

export type LabScenario = {
  id: string
  label: string
  description: string
  /** Leave out when every agent supports it. */
  agents?: readonly LabAgentId[]
  play: (chat: LabChat) => Promise<void>
}

export type LabActionGroup =
  | 'Reply'
  | 'Commands'
  | 'Files and tools'
  | 'Sub-agents'
  | 'Background tasks'
  | 'Waiting on you'
  | 'Trouble'
  | 'Session'

export type LabAction = {
  id: string
  label: string
  group: LabActionGroup
  /** The message sent when the agent is idle; while it works, the action joins the current turn. */
  prompt: string
  agents?: readonly LabAgentId[]
  /** Starts without a user message when idle. */
  wakes?: boolean
  run: LabReply
}
