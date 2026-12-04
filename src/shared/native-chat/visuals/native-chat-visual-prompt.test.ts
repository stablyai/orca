import { runInNewContext } from 'node:vm'
import { expect, it } from 'vitest'
import {
  buildNativeChatVisualDocument,
  readNativeChatVisualFrameMessage
} from './native-chat-visual-shell'
import {
  NATIVE_CHAT_VISUAL_PROMPT_MAX_LENGTH,
  nativeChatVisualPromptReply
} from './native-chat-visual-prompt'

// Runs the shipped in-frame script with only what it touches, and returns its sendPrompt and traffic.
function bootVisual(channel: string) {
  const srcdoc = buildNativeChatVisualDocument({
    html: '<body></body>',
    channel,
    theme: { colorScheme: 'light', tokens: {} }
  })
  const script = srcdoc.match(/<script>([\s\S]*?)<\/script>/)?.[1]
  if (!script) {
    throw new Error('The visual bootstrap is missing')
  }
  const posted: unknown[] = []
  const listeners: ((event: { source: unknown; data: unknown }) => void)[] = []
  const host = { postMessage: (data: unknown) => posted.push(data) }
  const window: Record<string, unknown> = {
    parent: host,
    top: host,
    addEventListener: (type: string, listener: (typeof listeners)[number]) => {
      if (type === 'message') {
        listeners.push(listener)
      }
    }
  }
  const document = { addEventListener: () => {}, getElementById: () => null }
  runInNewContext(script, { window, document, setTimeout })
  return {
    sendPrompt: window.sendPrompt as (text: string) => Promise<void>,
    posted,
    reply: (data: unknown) => listeners.forEach((listener) => listener({ source: host, data }))
  }
}

it('round-trips sendPrompt through the host as an MCP ui/message request', async () => {
  const visual = bootVisual('chan')
  const accepted = visual.sendPrompt('Break down Q3 by region')
  // One request at a time: a second call while the first is unanswered never reaches the host.
  await expect(visual.sendPrompt('Again')).rejects.toThrow('already being sent')
  expect(visual.posted).toHaveLength(1)
  expect(visual.posted[0]).toMatchObject({
    jsonrpc: '2.0',
    method: 'ui/message',
    params: { role: 'user', content: [{ type: 'text', text: 'Break down Q3 by region' }] }
  })
  const first = readNativeChatVisualFrameMessage(visual.posted[0], 'chan')
  expect(first).toEqual({ kind: 'prompt', id: 1, text: 'Break down Q3 by region' })
  expect(readNativeChatVisualFrameMessage(visual.posted[0], 'other')).toBeNull()
  // A reply on another channel is not this visual's answer.
  visual.reply(nativeChatVisualPromptReply(1, 'other', 'spoofed'))
  visual.reply(nativeChatVisualPromptReply(1, 'chan'))
  await expect(accepted).resolves.toBeUndefined()

  const refused = visual.sendPrompt('Second ask')
  visual.reply(nativeChatVisualPromptReply(2, 'chan', 'The chat did not take the message'))
  await expect(refused).rejects.toThrow('The chat did not take the message')
})

it.each([
  ['a slash command', '  /clear'],
  ['empty text', '   '],
  ['overlong text', 'a'.repeat(NATIVE_CHAT_VISUAL_PROMPT_MAX_LENGTH + 1)]
])('never lets a visual send %s', (_case, text) => {
  const visual = bootVisual('chan')
  void visual.sendPrompt(text)
  expect(readNativeChatVisualFrameMessage(visual.posted[0], 'chan')).toEqual({
    kind: 'prompt',
    id: 1,
    text: null
  })
})
