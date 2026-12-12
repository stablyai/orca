import { expect, it } from 'vitest'
import { JsonTextStructureValidator } from '../../json-stream/json-text-structure-limit'
import { REMOTE_RUNTIME_MAX_OUTBOUND_JSON_BYTES } from '../remote-runtime-memory-limits'
import { RUNTIME_RPC_STAGED_REPLY_PART_CHARS } from '../rpc/runtime-rpc-staged-reply'
import {
  REMOTE_RUNTIME_JSON_STRUCTURE_LIMITS,
  parseRemoteRuntimeJsonText,
  parseRemoteRuntimeReplyText
} from './remote-runtime-request-frames'
import {
  REMOTE_RUNTIME_STAGED_REPLY_JSON_STRUCTURE_LIMITS,
  readRuntimeRpcStagedReply
} from './runtime-rpc-staged-reply-read'

function tokenCount(text: string): number {
  const validator = new JsonTextStructureValidator({ structuralTokens: 1e9, nestingDepth: 64 })
  validator.consume(text)
  return validator.usage().structuralTokens
}

it('reads a >4 MiB staged reply past the single-frame token budgets', async () => {
  // Dense workspace-like rows (~16 bytes/token) that exceed both 4 MiB and the 512K single-frame budget.
  const rows = Array.from({ length: 100_000 }, (_, index) => ({
    id: index,
    name: 'workspace-row-example',
    branch: 'main'
  }))
  const reply = JSON.stringify({ id: 'r9', ok: true, result: { rows }, _meta: { runtimeId: 'rt' } })

  expect(Buffer.byteLength(reply)).toBeGreaterThan(REMOTE_RUNTIME_MAX_OUTBOUND_JSON_BYTES)
  const tokens = tokenCount(reply)
  expect(tokens).toBeGreaterThan(REMOTE_RUNTIME_JSON_STRUCTURE_LIMITS.structuralTokens)
  expect(tokens).toBeGreaterThan(512 * 1024)
  expect(tokens).toBeLessThanOrEqual(
    REMOTE_RUNTIME_STAGED_REPLY_JSON_STRUCTURE_LIMITS.structuralTokens
  )
  expect(() => parseRemoteRuntimeJsonText(reply)).toThrow()
  expect(() => parseRemoteRuntimeReplyText(reply)).toThrow()

  const read = await readRuntimeRpcStagedReply<{ rows: unknown[] }>(
    {
      id: 'r9',
      ok: false as const,
      error: {
        code: 'reply_staged',
        message: '',
        data: { replyId: 'kept', length: reply.length }
      }
    },
    async ({ offset }) => ({
      id: 'p',
      ok: true,
      result: { text: reply.slice(offset, offset + RUNTIME_RPC_STAGED_REPLY_PART_CHARS) },
      _meta: { runtimeId: 'rt' }
    })
  )

  expect(read.ok).toBe(true)
  if (!read.ok) {
    throw new Error('expected the staged reply to read')
  }
  expect(read.result.rows).toHaveLength(rows.length)
})

it('refuses a staged reply that exceeds the staged reply token budget', async () => {
  // `[0,0,...]` uses 1 structural token per comma, crossing the 8M cap at ~16.8 MB.
  const count = REMOTE_RUNTIME_STAGED_REPLY_JSON_STRUCTURE_LIMITS.structuralTokens + 1
  const overBudget = `{"id":"r10","ok":true,"result":[${'0,'.repeat(count)}0],"_meta":{"runtimeId":"rt"}}`
  expect(tokenCount(overBudget)).toBeGreaterThan(
    REMOTE_RUNTIME_STAGED_REPLY_JSON_STRUCTURE_LIMITS.structuralTokens
  )

  await expect(
    readRuntimeRpcStagedReply(
      {
        id: 'r10',
        ok: false as const,
        error: {
          code: 'reply_staged',
          message: '',
          data: { replyId: 'too-big', length: overBudget.length }
        },
        _meta: { runtimeId: 'rt' }
      },
      async ({ offset }) => ({
        id: 'p',
        ok: true,
        result: { text: overBudget.slice(offset, offset + RUNTIME_RPC_STAGED_REPLY_PART_CHARS) },
        _meta: { runtimeId: 'rt' }
      })
    )
  ).resolves.toMatchObject({
    id: 'r10',
    ok: false,
    error: {
      code: 'reply_too_large',
      message: 'The result is larger than this client reads.'
    },
    _meta: { runtimeId: 'rt' }
  })
})
