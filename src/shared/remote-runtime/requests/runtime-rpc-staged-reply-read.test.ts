import { expect, it } from 'vitest'
import { JsonTextStructureValidator } from '../../json-stream/json-text-structure-limit'
import { RUNTIME_RPC_STAGED_REPLY_PART_CHARS } from '../rpc/runtime-rpc-staged-reply'
import {
  REMOTE_RUNTIME_STAGED_REPLY_JSON_STRUCTURE_LIMITS,
  readRuntimeRpcStagedReply
} from './runtime-rpc-staged-reply-read'

function tokenCount(text: string): number {
  const validator = new JsonTextStructureValidator({ structuralTokens: 1e9, nestingDepth: 64 })
  validator.consume(text)
  return validator.usage().structuralTokens
}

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
