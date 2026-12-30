import { expect, test } from '@playwright/test'
import type {
  NativeChatBlock,
  NativeChatMessage
} from '../../src/shared/native-chat/native-chat-types'

// PR #71605: the page fell 25 px and snapped back each time text took the live line's place.
type Step = { play: 'say'; words: string; chunk?: number } | { play: 'think' | 'tool' | 'image' }

const PARAGRAPH =
  'The importer reads each row once, checks its columns and writes the result to the new table. '
const say = (words = PARAGRAPH.repeat(3), chunk?: number): Step => ({ play: 'say', words, chunk })

const TURN: Step[] = [
  say(),
  { play: 'tool' },
  say(),
  { play: 'think' },
  say(),
  { play: 'image' },
  say(),
  say(),
  { play: 'tool' },
  // A first word that comes in pieces, then a reply that opens on code: both have text before they draw any.
  say('Understood, it is fine.', 2),
  { play: 'tool' },
  say('```ts\nconst a = 1\n```\n', 5)
]

/** Plays the turn and returns how far any row on screen moved down between two painted frames. */
async function playTurn(steps: Step[]): Promise<{ frames: number; drops: string[] }> {
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
  const rows: NativeChatMessage[] = []
  const put = (
    id: string,
    role: NativeChatMessage['role'],
    blocks: NativeChatBlock[],
    state: 'running' | 'completed' = 'completed'
  ) => {
    const found = rows.findIndex((row) => row.id === id)
    const at = found === -1 ? rows.length : found
    const now = Date.now()
    rows[at] = {
      id,
      role,
      blocks,
      state,
      source: 'transcript',
      timestamp: rows[at]?.timestamp ?? now,
      journalPosition: { sequence: at + 1, index: 0 },
      journalRevision: state === 'running' ? 1 : 2,
      ...(state === 'completed' ? { completedAt: now } : {})
    }
    const show: unknown = Reflect.get(window, 'showTurn')
    if (typeof show === 'function') {
      show({ messages: [...rows], isWorking: id !== 'earlier' })
    }
  }
  const text = (words: string): NativeChatBlock[] => [{ type: 'text', text: words }]
  put('earlier-ask', 'user', text('How does the importer work?'))
  put('earlier', 'assistant', text('It copies one row at a time.\n\n'.repeat(20)))
  await wait(300)
  put('ask', 'user', text('Please check it.'))
  await wait(500)

  const scroller = document.querySelector('[data-native-chat-scroll]')!
  const drops: string[] = []
  let before = new Map<string, number>()
  let frames = 0
  let step = ''
  const painted = new MessageChannel()
  painted.port1.onmessage = () => {
    const box = scroller.getBoundingClientRect()
    const tops = new Map<string, number>()
    for (const row of scroller.querySelectorAll<HTMLElement>('[data-native-chat-row-key]')) {
      const { top, bottom } = row.getBoundingClientRect()
      if (bottom > box.top && top < box.bottom) {
        tops.set(row.dataset.nativeChatRowKey!, top)
      }
    }
    const fell = Math.max(0, ...[...tops].map(([key, top]) => top - (before.get(key) ?? top)))
    if (fell > 0.6) {
      drops.push(`${fell.toFixed(1)} px at ${step}`)
    }
    before = tops
    frames += 1
  }
  let recording = true
  const record = () => {
    if (recording) {
      painted.port2.postMessage(null)
      requestAnimationFrame(record)
    }
  }
  record()
  for (const [index, played] of steps.entries()) {
    const id = `step-${index}`
    step = `${id} ${played.play}`
    if (played.play === 'say') {
      for (let end = played.chunk ?? 60; end < played.words.length; end += played.chunk ?? 60) {
        put(id, 'assistant', text(played.words.slice(0, end)), 'running')
        await wait(50)
      }
      put(id, 'assistant', text(played.words))
    } else if (played.play === 'think') {
      put(id, 'reasoning', text('Look at the reader first.'), 'running')
      await wait(300)
      put(id, 'reasoning', text('Look at the reader first.'))
    } else if (played.play === 'tool') {
      const call = {
        type: 'tool-call' as const,
        name: 'Read',
        input: { file_path: 'a.ts' },
        callId: id
      }
      put(id, 'assistant', [{ ...call, state: 'running' }], 'running')
      await wait(300)
      put(id, 'assistant', [
        { ...call, state: 'completed' },
        { type: 'tool-result', output: 'ok', callId: id }
      ])
    } else {
      const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="160"/>'
      const url = `data:image/svg+xml,${encodeURIComponent(svg)}`
      put(id, 'assistant', [{ type: 'image-ref', url }])
    }
    // Long enough for the text to finish appearing and Thinking to stand below it.
    await wait(800)
  }
  recording = false
  return { frames, drops }
}

// A turn plays in real time, and a cold start compiles the chat first.
test.setTimeout(90_000)

for (const width of [320, 560]) {
  test(`the page never moves the wrong way as text starts during a turn, ${width}px`, async ({
    page
  }) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    const id = encodeURIComponent('native-chat/viewport/scroll/NativeChatTurnScroll:turn')
    await page.goto(`/fixtures.html?theme=dark&id=${id}`)
    await page.waitForFunction(() => Reflect.has(window, 'showTurn'))
    await page.addStyleTag({ content: `#component-fixture-frame { width: ${width}px !important }` })
    const { frames, drops } = await page.evaluate(playTurn, TURN)
    expect(frames).toBeGreaterThan(100)
    expect(drops).toEqual([])
  })
}
