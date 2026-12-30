import type { LabAgentId } from '../scenarios/lab-contract.ts'

/** What the panel starts with; every field is a flag of `pnpm dev:chat-lab`. */
export type LabOptions = {
  agent: LabAgentId
  scenario: string
  /** Chat width in pixels; null fills the window. */
  width: number | null
  speed: number | 'instant'
  panel: boolean
  workspace: string
}

export type LabLaunch = {
  home: string
  userDataPath: string
  socketPath: string
  theme: 'dark' | 'light' | 'system'
  /** The simulated executable for each agent. */
  commands: Record<LabAgentId, string>
  options: LabOptions
}

/** Reads what start-lab.mjs passed; the lab config is unusable without it. */
export function readLabLaunch(env: NodeJS.ProcessEnv): LabLaunch {
  const raw = env.ORCA_CHAT_LAB
  if (!raw) {
    throw new Error('Start the native chat lab with `pnpm dev:chat-lab`.')
  }
  // start-lab.mjs is the only writer, and it validates its flags first.
  return JSON.parse(raw)
}
