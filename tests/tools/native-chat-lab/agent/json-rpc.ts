import {
  asObject,
  asText,
  isObject,
  readJsonLines,
  writeJsonLine,
  type JsonObject
} from './json-lines.ts'

export class RpcError extends Error {
  code: number
  data: unknown
  constructor(code: number, message: string, data?: unknown) {
    super(message)
    this.code = code
    this.data = data
  }
}

export type RpcServer = {
  notify: (method: string, params: JsonObject) => void
  ask: (method: string, params: JsonObject) => { id: number; answer: Promise<JsonObject> }
  withdraw: (id: number, answer: JsonObject) => void
}

/**
 * Answers a client over stdio. `handle` returns the result, or throws an `RpcError`.
 * `envelope` is what every outgoing message carries: Codex leaves the version out.
 */
export function serveJsonRpc(
  envelope: JsonObject,
  handle: (method: string, params: JsonObject) => JsonObject | Promise<JsonObject>
): RpcServer {
  const waiting = new Map<number, (answer: JsonObject) => void>()
  let lastId = 0
  const settle = (id: number, answer: JsonObject): void => {
    waiting.get(id)?.(answer)
    waiting.delete(id)
  }
  readJsonLines((message) => {
    const method = asText(message.method)
    if (!method) {
      settle(Number(message.id), isObject(message.error) ? {} : asObject(message.result))
      return
    }
    const params = asObject(message.params)
    void (async () => {
      try {
        const result = await handle(method, params)
        if (message.id !== undefined) {
          writeJsonLine({ ...envelope, id: message.id, result })
        }
      } catch (error) {
        if (message.id === undefined) {
          return
        }
        const { code, data } = error instanceof RpcError ? error : { code: -32603, data: undefined }
        writeJsonLine({
          ...envelope,
          id: message.id,
          error: { code, message: error instanceof Error ? error.message : String(error), data }
        })
      }
    })()
  })
  return {
    notify: (method, params) => writeJsonLine({ ...envelope, method, params }),
    ask: (method, params) => {
      lastId += 1
      const id = lastId
      const answer = new Promise<JsonObject>((resolve) => waiting.set(id, resolve))
      writeJsonLine({ ...envelope, id, method, params })
      return { id, answer }
    },
    withdraw: settle
  }
}
