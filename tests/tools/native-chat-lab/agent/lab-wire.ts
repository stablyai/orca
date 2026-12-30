import type { LabAgentId } from '../scenarios/lab-contract.ts'
import type { LabFailure, LabPlanStep, LabQuestion, LabToolCall } from '../scenarios/lab-script.ts'

export type IncomingMessage = {
  /** The provider's own id for this message. */
  id: string
  text: string
  /** The provider's message content, echoed back unchanged. */
  content: unknown
}

export type TurnEnd =
  | { outcome: 'completed' }
  | { outcome: 'interrupted' }
  | { outcome: 'failed'; failure: LabFailure | null }

export type ToolResult = { output: string; fails: boolean; exitCode: number }
export type TaskEnd = 'completed' | 'failed' | 'stopped'
export type Decision = 'allow' | 'deny' | 'cancel'

export type StreamedText = { append: (delta: string) => void; end: () => void }

export type RunningTool = {
  id: string
  append: (delta: string) => void
  end: (result: ToolResult) => void
}

/** One agent's stream: the main one's, or a sub-agent's. */
export type WireLane = {
  text: () => StreamedText
  thought: () => StreamedText
  tool: (call: LabToolCall) => RunningTool
}

export type WireSubagent = {
  id: string
  lane: WireLane
  progress: (activity: string, tokens: number) => void
  end: (end: TaskEnd, result: string) => void
}

export type WireBackground = {
  id: string
  append: (delta: string) => void
  end: (end: TaskEnd) => void
}

/** Each turn adds to the context, but history alone never fills it: `contextUsed` does that. */
export function grownContext(tokens: number, window: number): number {
  return Math.max(tokens, Math.min(tokens + 3500, window * 0.6))
}

/** What the engine does when Orca asks something of the agent. */
export type WireHost = {
  message: (message: IncomingMessage) => void
  interrupt: () => void
  stopTask: (id: string) => void
}

/** Encodes neutral steps as one provider's real protocol. Everything Orca sees comes from here. */
export type LabWire = {
  agent: LabAgentId
  /** Orca's id for the chat. */
  chatId: string
  main: WireLane
  openTurn: (message: IncomingMessage | null) => void
  closeTurn: (end: TurnEnd) => void
  /** Accepts a message into the running turn. False when the provider restarts the turn instead. */
  steer: (message: IncomingMessage) => boolean
  subagent: (task: { name: string; prompt: string; background: boolean }) => WireSubagent
  background: (task: { command: string; description: string; monitor: boolean }) => WireBackground
  approve: (tool: RunningTool, call: LabToolCall) => Promise<Decision>
  ask: (questions: LabQuestion[]) => Promise<string | null>
  proposePlan: (markdown: string) => Promise<Decision>
  /** The turn ended first: withdraws every open prompt, which then resolves as cancelled. */
  cancelPrompts: () => void
  plan: (steps: LabPlanStep[]) => void
  goal: (objective: string | null) => void
  retry: (attempt: number, of: number) => void
  compact: () => { end: () => void }
  contextUsed: (percent: number) => void
}

export type CreateLabWire = (host: WireHost) => LabWire

export type LabProgram = {
  args: string[]
  workspace: string
  /** A folder inside this run's temporary files, for what a provider would write. */
  scratch: string
  openChat: (createWire: CreateLabWire) => void
}
