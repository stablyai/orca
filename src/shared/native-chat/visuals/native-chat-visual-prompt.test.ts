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
  const listeners = new Map<string, ((event: unknown) => void)[]>()
  // postMessage clones into the host's realm, leaving the visual's prototypes behind.
  const host = { postMessage: (data: unknown) => posted.push(structuredClone(data)) }
  const globals: { sendPrompt?: (text: string) => Promise<unknown> } = {}
  const window = {
    parent: host,
    top: host,
    addEventListener: (type: string, listener: (event: unknown) => void) => {
      listeners.set(type, [...(listeners.get(type) ?? []), listener])
    },
    // The script installs its global here.
    set sendPrompt(installed: (text: string) => Promise<unknown>) {
      globals.sendPrompt = installed
    }
  }
  const document = { addEventListener: () => {}, getElementById: () => null }
  // Stand-ins for the browser's events: the script reads eventPhase and type through their own getters.
  class Event {
    phase = 2
    constructor(
      readonly name: string,
      public isTrusted: boolean
    ) {}
    get eventPhase(): number {
      return this.phase
    }
    get type(): string {
      return this.name
    }
  }
  class KeyboardEvent extends Event {
    get repeat(): boolean {
      return false
    }
  }
  const context = createContext({ window, document, setTimeout, Event, KeyboardEvent })
  runInContext(script, context)
  const fire = (type: string, event: unknown) =>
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
    /** A press, with `during` running as the visual's own handler while it is dispatched. */
    press: (isTrusted: boolean, during?: () => void) => {
      const event = new Event('pointerdown', isTrusted)
      listeners.get('pointerdown')?.forEach((listener) => listener(event))
      during?.()
      event.phase = 0
      return event
    },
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

it('carries the gesture key once per trusted press, only while it is dispatched', async () => {
  const visual = bootVisual('chan')
  const gestures: unknown[] = []
  // Each ask is answered at once, so the next call is never refused as already in flight.
  const ask = () => {
    const sent = visual.sendPrompt('Explain this step')
    const message = readNativeChatVisualFrameMessage(visual.posted.at(-1), 'chan')
    gestures.push(message && 'gesture' in message ? message.gesture : undefined)
    if (message?.kind === 'prompt') {
      visual.reply(nativeChatVisualPromptReply(message.id, 'chan'))
    }
    return sent
  }
  await ask()
  visual.press(false, () => void ask())
  // One press, one key: a second call from the same press goes out without it.
  visual.press(true, () => {
    void ask()
    void ask()
  })
  // A timer the visual starts from a press runs after dispatch, without the key.
  visual.press(true)
  await ask()
  // The visual re-dispatching a press it saved: dispatching again makes it untrusted.
  const saved = visual.press(true)
  saved.isTrusted = false
  saved.phase = 2
  await ask()
  expect(gestures).toEqual([null, null, 'key', null, null, null])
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
  let sent: Promise<unknown> = Promise.resolve()
  visual.press(true, () => {
    sent = visual.sendPrompt('Explain this step')
  })
  visual.reply(nativeChatVisualPromptReply(1, 'chan'))
  await sent
  expect(readNativeChatVisualFrameMessage(visual.posted[0], 'chan')).toMatchObject({
    gesture: 'key'
  })
  expect(visual.runVisual('leaked.filter(Boolean)')).toEqual([])
})
