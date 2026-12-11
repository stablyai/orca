import { describe, expect, it } from 'vitest'
import {
  AGENT_DRAFT_PASTE_CHUNK_MAX_BYTES,
  iterateAgentDraftPasteContentChunks
} from './agent-draft-paste-chunks'
import { BRACKETED_PASTE_END, BRACKETED_PASTE_START } from './terminal-bracketed-paste-text'

describe('iterateAgentDraftPasteContentChunks', () => {
  it('writes a non-BMP character once when it starts a new chunk', () => {
    const content = `${'a'.repeat(AGENT_DRAFT_PASTE_CHUNK_MAX_BYTES - 1)}\u{1F600}\u001b\u{1F680}b`
    const chunks = [...iterateAgentDraftPasteContentChunks(content)]

    expect(chunks[0]).toBe(BRACKETED_PASTE_START)
    expect(chunks.at(-1)).toBe(BRACKETED_PASTE_END)
    expect(chunks.slice(1, -1)).toEqual([
      'a'.repeat(AGENT_DRAFT_PASTE_CHUNK_MAX_BYTES - 1),
      '\u{1F600}␛\u{1F680}b'
    ])
  })

  it('never splits or repeats a surrogate pair across small chunks', () => {
    const content = 'a\u{1F600}\u{1F600}b\u{1F680}\u001b\u{1F680}'
    const chunks = [...iterateAgentDraftPasteContentChunks(content, 4)].slice(1, -1)

    expect(chunks).toEqual(['a', '\u{1F600}', '\u{1F600}', 'b', '\u{1F680}', '␛', '\u{1F680}'])
  })
})
