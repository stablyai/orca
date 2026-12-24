export type ScriptLaunch = {
  id: string
  file: string
  cwd: string
  runtime: 'node' | 'python3' | 'python'
  args: string[]
  env: Record<string, string>
  breakpoints: number[]
  debug: boolean
}

export type DebugStep = 'continue' | 'next' | 'in' | 'out'
export type ScriptFrame = { name: string; file: string; line: number }
export type ScriptPause = { stack: ScriptFrame[]; variables: string[] }
export type ScriptEvent =
  | { type: 'pause'; data: ScriptPause }
  | { type: 'output'; text: string }
  | { type: 'exit'; code: number | null }

export type ScriptDebugApi = {
  start: (launch: ScriptLaunch) => Promise<void>
  control: (id: string, action: DebugStep | 'stop') => Promise<void>
  listen: (listener: (id: string, event: ScriptEvent) => void) => () => void
}
