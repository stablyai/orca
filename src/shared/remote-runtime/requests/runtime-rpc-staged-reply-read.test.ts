import { expect, it } from 'vitest'
import { JsonTextStructureValidator } from '../../json-stream/json-text-structure-limit'
import { RUNTIME_RPC_STAGED_REPLY_PART_CHARS } from '../rpc/runtime-rpc-staged-reply'
import { parseRemoteRuntimeJsonText } from './remote-runtime-request-frames'
import { readRuntimeRpcStagedReply } from './runtime-rpc-staged-reply-read'

function tokenCount(text: string): number {
  const validator = new JsonTextStructureValidator({ structuralTokens: 1e9, nestingDepth: 64 })
  validator.consume(text)
  return validator.usage().structuralTokens
}

// A dense list, like a host's workspace or session rows: many structure tokens per byte.
const rows = Array.from({ length: 45_000 }, (_, index) => ({ id: index, name: 'x' }))
const reply = JSON.stringify({ id: 'r9', ok: true, result: { rows }, _meta: { runtimeId: 'rt' } })

it('reads a staged reply that passes the 256K request token budget', async () => {
  expect(tokenCount(reply)).toBeGreaterThan(256 * 1024)
  expect(tokenCount(reply)).toBeLessThanOrEqual(512 * 1024)
  expect(() => parseRemoteRuntimeJsonText(reply)).toThrow()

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

it('refuses a staged reply that exceeds the 512K reply token budget', async () => {
  const overBudget = JSON.stringify({
    id: 'r10',
    ok: true,
    result: Array.from({ length: 600 * 1024 }, () => 0),
    _meta: { runtimeId: 'rt' }
  })
  expect(tokenCount(overBudget)).toBeGreaterThan(512 * 1024)

  await expect(
    readRuntimeRpcStagedReply(
      {
        id: 'r10',
        ok: false as const,
        error: {
          code: 'reply_staged',
          message: '',
          data: { replyId: 'too-big', length: overBudget.length }
        }
      },
      async ({ offset }) => ({
        id: 'p',
        ok: true,
        result: { text: overBudget.slice(offset, offset + RUNTIME_RPC_STAGED_REPLY_PART_CHARS) },
        _meta: { runtimeId: 'rt' }
      })
    )
  ).rejects.toThrow('Remote Orca runtime returned an invalid staged reply.')
})
