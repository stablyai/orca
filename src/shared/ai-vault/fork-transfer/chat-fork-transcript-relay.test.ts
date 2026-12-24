import { describe, expect, it } from 'vitest'
import { relayChatForkTranscript, type ChatForkRelayCall } from './chat-fork-transcript-relay'

const EXPORT_ID = '11111111-1111-4111-8111-111111111111'
const IMPORT_ID = '22222222-2222-4222-8222-222222222222'
const SOURCE_SESSION = '33333333-3333-4333-8333-333333333333'
const PLACED_SESSION = '44444444-4444-4444-8444-444444444444'
const SHA = 'a'.repeat(64)
// Ten bytes moved four at a time: chunks "0123", "4567", "89".
const SOURCE_BYTES = '0123456789'

function hosts(
  options: { failAppendAt?: number; dropReplyAt?: number; dropCommitReply?: boolean } = {}
) {
  const calls: string[] = []
  const received: string[] = []
  let placements = 0
  let dropped = false
  const sourceCall: ChatForkRelayCall = async (method, params) => {
    calls.push(`source ${method}`)
    if (method === 'aiVault.exportChatFork') {
      return {
        exportId: EXPORT_ID,
        agent: 'claude',
        byteLength: 10,
        sha256: SHA,
        sourceSessionId: SOURCE_SESSION,
        chunkBytes: 4
      }
    }
    if (method === 'aiVault.readChatForkExport') {
      const offset = Number(params.offset)
      const bytes = SOURCE_BYTES.slice(offset, offset + Number(params.length))
      return { bytesBase64: Buffer.from(bytes).toString('base64'), eof: offset + 4 >= 10 }
    }
    return { released: true }
  }
  const targetCall: ChatForkRelayCall = async (method, params) => {
    calls.push(`target ${method}`)
    if (method === 'aiVault.beginChatForkImport') {
      expect(params).toMatchObject({ byteLength: 10, sha256: SHA, worktree: 'id:wt-target' })
      return { importId: IMPORT_ID, chunkBytes: 8 }
    }
    if (method === 'aiVault.appendChatForkImport') {
      const chunk = Buffer.from(String(params.bytesBase64), 'base64').toString()
      if (received.join('').length === options.failAppendAt) {
        throw new Error('disk full')
      }
      const offset = Number(params.offset)
      // Like the host: a chunk it already holds is acknowledged, never written twice.
      if (offset < received.join('').length) {
        return { acknowledgedOffset: offset + chunk.length }
      }
      received.push(chunk)
      if (offset === options.dropReplyAt && !dropped) {
        dropped = true
        throw new Error('socket closed')
      }
      return { acknowledgedOffset: offset + chunk.length }
    }
    if (method === 'aiVault.commitChatForkImport') {
      placements += 1
      if (options.dropCommitReply && placements === 1) {
        throw new Error('socket closed')
      }
      return {
        agent: 'claude',
        sessionId: PLACED_SESSION,
        filePath: '/target/.claude/projects/-work-target/x.jsonl',
        cwd: '/work/target',
        worktreeId: 'wt-target',
        resumeCursor: 'cursor-1'
      }
    }
    return { cancelled: true }
  }
  return { calls, received, sourceCall, targetCall }
}

describe('relayChatForkTranscript', () => {
  it('moves every chunk in order with the source’s hash, then releases the export', async () => {
    const { calls, received, sourceCall, targetCall } = hosts()
    const progress: number[] = []
    const result = await relayChatForkTranscript({
      source: { terminal: { sessionId: SOURCE_SESSION, throughEntryId: 'entry-1' } },
      targetWorktree: 'id:wt-target',
      sourceCall,
      targetCall,
      onProgress: (done) => progress.push(done)
    })
    expect(received).toEqual(['0123', '4567', '89'])
    expect(progress).toEqual([0, 4, 8, 10])
    expect(result.importId).toBe(IMPORT_ID)
    expect(result.placed.sessionId).toBe(PLACED_SESSION)
    expect(calls.at(-1)).toBe('source aiVault.releaseChatForkExport')
    expect(calls).not.toContain('target aiVault.cancelChatForkImport')
  })

  it('cancels the import and releases the export when an append fails', async () => {
    const { calls, sourceCall, targetCall } = hosts({ failAppendAt: 4 })
    await expect(
      relayChatForkTranscript({
        source: { terminal: { sessionId: SOURCE_SESSION, throughEntryId: 'entry-1' } },
        targetWorktree: 'id:wt-target',
        sourceCall,
        targetCall
      })
    ).rejects.toThrow('disk full')
    expect(calls).toContain('source aiVault.releaseChatForkExport')
    expect(calls).toContain('target aiVault.cancelChatForkImport')
    expect(calls).not.toContain('target aiVault.commitChatForkImport')
  })

  it('resends an append and a commit whose replies were lost, without duplicating either', async () => {
    const { calls, received, sourceCall, targetCall } = hosts({
      dropReplyAt: 4,
      dropCommitReply: true
    })
    const result = await relayChatForkTranscript({
      source: { terminal: { sessionId: SOURCE_SESSION, throughEntryId: 'entry-1' } },
      targetWorktree: 'id:wt-target',
      sourceCall,
      targetCall
    })
    expect(received).toEqual(['0123', '4567', '89'])
    expect(result.placed.sessionId).toBe(PLACED_SESSION)
    expect(calls).not.toContain('target aiVault.cancelChatForkImport')
  })

  it('finishes a sent commit when the caller aborts mid-commit, and never cancels it', async () => {
    const { calls, sourceCall, targetCall } = hosts({ dropCommitReply: true })
    const abort = new AbortController()
    const result = await relayChatForkTranscript({
      source: { terminal: { sessionId: SOURCE_SESSION, throughEntryId: 'entry-1' } },
      targetWorktree: 'id:wt-target',
      sourceCall,
      targetCall: (method, params) => {
        if (method === 'aiVault.commitChatForkImport') {
          abort.abort()
        }
        return targetCall(method, params)
      },
      signal: abort.signal
    })
    expect(result.placed.sessionId).toBe(PLACED_SESSION)
    expect(calls).not.toContain('target aiVault.cancelChatForkImport')
  })

  it('names the copy with the chosen title instead of the source chat’s', async () => {
    const { sourceCall, targetCall } = hosts()
    const begun: Record<string, unknown>[] = []
    await relayChatForkTranscript({
      source: { terminal: { sessionId: SOURCE_SESSION, throughEntryId: 'entry-1' } },
      targetWorktree: 'id:wt-target',
      sourceCall: async (method, params) => {
        const reply = await sourceCall(method, params)
        return method === 'aiVault.exportChatFork' ? { ...Object(reply), title: 'DevOps' } : reply
      },
      targetCall: (method, params) => {
        if (method === 'aiVault.beginChatForkImport') {
          begun.push(params)
        }
        return targetCall(method, params)
      },
      title: 'DevOps (Fork)'
    })
    expect(begun[0]?.title).toBe('DevOps (Fork)')
  })
})
