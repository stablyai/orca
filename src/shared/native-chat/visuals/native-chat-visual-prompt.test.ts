import { createContext, runInContext } from 'node:vm'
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
    gestureKey: 'key',
    theme: { colorScheme: 'light', tokens: {} }
  })
  const script = srcdoc.match(/<script>([\s\S]*?)<\/script>/)?.[1]
  if (!script) {
    throw new Error('The visual bootstrap is missing')
  }
  const posted: unknown[] = []
  const listeners = new Map<string, ((event: Record<string, unknown>) => void)[]>()
  const host = { postMessage: (data: unknown) => posted.push(data) }
  const globals: { sendPrompt?: (text: string) => Promise<unknown> } = {}
  const window = {
    parent: host,
    top: host,
    addEventListener: (type: string, listener: (event: Record<string, unknown>) => void) => {
      listeners.set(type, [...(listeners.get(type) ?? []), listener])
    },
    // The script installs its global here.
    set sendPrompt(installed: (text: string) => Promise<unknown>) {
      globals.sendPrompt = installed
    }
  }
  const document = { addEventListener: () => {}, getElementById: () => null }
  const context = createContext({ window, document, setTimeout })
  runInContext(script, context)
  const fire = (type: string, event: Record<string, unknown>) =>
    listeners.get(type)?.forEach((listener) => listener(event))
  const { sendPrompt } = globals
  if (!sendPrompt) {
    throw new Error('The visual has no sendPrompt')
  }
  return {
    sendPrompt,
    posted,
    /** Runs the visual's own code in the frame's realm, after the shell script. */
    runVisual: (code: string): unknown => runInContext(code, context),
    press: (isTrusted: boolean) => fire('pointerdown', { isTrusted }),
    reply: (data: unknown) => fire('message', { source: host, data })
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
  expect(first).toEqual({ kind: 'prompt', id: 1, text: 'Break down Q3 by region', gesture: null })
  expect(readNativeChatVisualFrameMessage(visual.posted[0], 'other')).toBeNull()
  // A reply on another channel is not this visual's answer.
  visual.reply(nativeChatVisualPromptReply(1, 'other', 'spoofed'))
  visual.reply(nativeChatVisualPromptReply(1, 'chan'))
  await expect(accepted).resolves.toBeUndefined()

  const refused = visual.sendPrompt('Second ask')
  visual.reply(nativeChatVisualPromptReply(2, 'chan', 'The chat did not take the message'))
  await expect(refused).rejects.toThrow('The chat did not take the message')
})

// The host's own check: a visual can post a hand-built request past sendPrompt.
it.each([
  ['a slash command', ['  /clear']],
  ['empty text', ['   ']],
  ['overlong text', ['a'.repeat(NATIVE_CHAT_VISUAL_PROMPT_MAX_LENGTH + 1)]],
  ['overlong blocks', ['a'.repeat(3000), 'b'.repeat(3000)]],
  ['too many blocks', Array.from({ length: 17 }, () => 'a')]
])('never lets a visual send %s', (_case, texts) => {
  const request = {
    channel: 'chan',
    jsonrpc: '2.0',
    id: 1,
    method: 'ui/message',
    params: { role: 'user', content: texts.map((text) => ({ type: 'text', text })) }
  }
  expect(readNativeChatVisualFrameMessage(request, 'chan')).toMatchObject({ text: null })
})

it('carries the gesture key once per trusted press inside the visual, never otherwise', async () => {
  const visual = bootVisual('chan')
  const gestureOf = (index: number) => {
    const message = readNativeChatVisualFrameMessage(visual.posted[index], 'chan')
    return message && 'gesture' in message ? message.gesture : undefined
  }
  const ask = async (index: number) => {
    const sent = visual.sendPrompt('Explain this step')
    visual.reply(nativeChatVisualPromptReply(index + 1, 'chan'))
    await sent
    return gestureOf(index)
  }
  expect(await ask(0)).toBeNull()
  visual.press(false)
  expect(await ask(1)).toBeNull()
  visual.press(true)
  expect(await ask(2)).toBe('key')
  // One press, one key: a second call from the same click goes out without it.
  expect(await ask(3)).toBeNull()
  // A timer the visual starts from a press runs after that press's task, without the key.
  visual.press(true)
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(await ask(4)).toBeNull()
})

it('never hands the gesture key to the visual through accessors it plants', async () => {
  const visual = bootVisual('chan')
  visual.runVisual(`
    var leaked = []
    ;['channel', 'gesture', 'type', 'id', 'params', 'url'].forEach(function (name) {
      Object.defineProperty(Object.prototype, name, {
        get: function () { leaked.push(this.gesture) },
        set: function () { leaked.push(this.gesture) },
        configurable: true
      })
    })
  `)
  visual.press(true)
  const sent = visual.sendPrompt('Explain this step')
  visual.reply(nativeChatVisualPromptReply(1, 'chan'))
  await sent
  expect(visual.runVisual('leaked.filter(Boolean)')).toEqual([])
})
