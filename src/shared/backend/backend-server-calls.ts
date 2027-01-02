export const SERVER_CALL = 'runtime-control.serverCall'
export const SERVER_EVENT = 'runtime-stream.serverEvent'

export type ServerRequest = { selector: string } & (
  | {
      op: 'call'
      method: string
      params: unknown
      timeoutMs?: number
      revision?: number
      incarnation?: string
      /** Main checked that a window's own document asked. */
      fromWindow?: boolean
      options: {
        background?: boolean
        wake?: boolean
        wakeBudget?: false
        personAsked?: boolean
        expectedEnvironmentRuntimeId?: string
      }
    }
  | { op: 'download'; id: string; params: unknown; revision?: number; timeoutMs?: number }
)
