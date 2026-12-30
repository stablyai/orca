import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { RpcError } from './json-rpc.ts'
import { asText, type JsonObject } from './json-lines.ts'

type Summary = { id: string; status: string }

// Orca verifies the fork in a separate app-server process. Only turn identities cross that boundary.
export function codexForkHistory(scratch: string) {
  const folder = join(scratch, 'codex-turns')
  mkdirSync(folder, { recursive: true })
  const file = (id: string) => {
    if (!/^[a-zA-Z0-9_-]+$/.test(id)) {
      throw new RpcError(-32602, 'Invalid lab thread ID')
    }
    return join(folder, `${id}.jsonl`)
  }
  const read = (id: string): Summary[] => {
    const source = file(id)
    return existsSync(source)
      ? readFileSync(source, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line))
      : []
  }
  return {
    finish(threadId: string, id: string, status: string) {
      appendFileSync(file(threadId), `${JSON.stringify({ id, status })}\n`)
    },
    request(method: string, params: JsonObject): JsonObject | undefined {
      const threadId = asText(params.threadId)
      if (method === 'thread/read') {
        return { thread: { id: threadId, historyMode: 'paginated', turns: [] } }
      }
      if (method === 'thread/turns/list') {
        const data = read(threadId)
        if (params.sortDirection !== 'asc') {
          data.reverse()
        }
        const start = Number(params.cursor ?? 0)
        const end = start + Number(params.limit ?? 100)
        return { data: data.slice(start, end), nextCursor: end < data.length ? String(end) : null }
      }
      if (method !== 'thread/fork') {
        return undefined
      }
      const turns = read(threadId)
      const boundary = params.lastTurnId ?? params.beforeTurnId
      const at = turns.findIndex((turn) => turn.id === boundary)
      if (boundary && at === -1) {
        throw new RpcError(-32602, 'Unknown lab fork point')
      }
      const prefix = boundary ? turns.slice(0, at + (params.lastTurnId ? 1 : 0)) : turns
      const id = randomUUID()
      writeFileSync(file(id), prefix.map((t) => `${JSON.stringify(t)}\n`).join(''), { flag: 'wx' })
      return { thread: { id, historyMode: 'paginated', turns: [] } }
    }
  }
}
