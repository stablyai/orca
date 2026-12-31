import { expect, test } from '@playwright/test'
import type {
  NativeChatBlock,
  NativeChatMessage
} from '../../src/shared/native-chat/native-chat-types'

// PR #71605: the page fell up to 33 px each time text or a call took the live line's place.
// Allowed to move down, so left out: the fold and Stop at a turn's end, a silent reply (33 px), a
// question that opens or is answered, and a waiting message as the agent takes it (7 px).
type Step =
  | { play: 'say'; words: string; chunk?: number }
  | { play: 'think' | 'tool' | 'image' | 'quick' }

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
  { play: 'tool' },
  { play: 'tool' },
  { play: 'quick' },
  // A first word that comes in pieces, then a reply that opens on code: both have text before they draw any.
  say('Understood, it is fine.', 2),
  { play: 'tool' },
  say('```ts\nconst a = 1\n```\n', 5)
]

/** Plays the turn and lists each time a row on screen moved down from one painted frame to the next. */
async function playTurn(steps: Step[]): Promise<{
  comparedFrames: number
  emptySamples: number
  unsharedTransitions: number
  upwardPx: number
  scrollDelta: number
  drops: string[]
}> {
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
  const call = async (id: string, ms: number) => {
    const block = {
      type: 'tool-call' as const,
      name: 'Bash',
      input: { command: `run ${id}` },
      callId: id
    }
    put(id, 'assistant', [{ ...block, state: 'running' }], 'running')
    await wait(ms)
    put(id, 'assistant', [
      { ...block, state: 'completed' },
      { type: 'tool-result', output: 'ok', callId: id }
    ])
  }
  const text = (words: string): NativeChatBlock[] => [{ type: 'text', text: words }]
  put('earlier-ask', 'user', text('How does the importer work?'))
  put('earlier', 'assistant', text('It copies one row at a time.\n\n'.repeat(20)))
  await wait(300)
  put('ask', 'user', text('Please check it.'))
  await wait(500)

  const scroller = document.querySelector('[data-native-chat-scroll]')!
  const startScrollTop = scroller.scrollTop
  const drops: string[] = []
  let before: Map<string, number> | null = null
  let tops: Map<string, number> | null = null
  let ticks = 0
  let comparedFrames = 0
  let emptySamples = 0
  let unsharedTransitions = 0
  let upwardPx = 0
  let step = ''
  // Reads in the render step, after the page's own size observers and right before the paint. Read
  // later, a commit not painted yet looks like a jump. Sizes those observers change deliver again.
  const read = () => {
    const box = scroller.getBoundingClientRect()
    const next = new Map<string, number>()
    for (const row of scroller.querySelectorAll<HTMLElement>('[data-native-chat-row-key]')) {
      const key = row.dataset.nativeChatRowKey
      if (!key) {
        continue
      }
      const { top, bottom } = row.getBoundingClientRect()
      if (bottom > box.top && top < box.bottom) {
        next.set(key, top)
      }
    }
    tops = next
  }
  const observer = new ResizeObserver(read)
  const probe = document.body.appendChild(document.createElement('div'))
  observer.observe(probe)
  observer.observe(document.querySelector('[data-native-chat-window]')!)
  observer.observe(document.querySelector('[data-native-chat-transcript-column]')!)
  let recording = true
  const frame = () => {
    // The last read of the frame before is what that frame painted.
    if (tops !== null) {
      if (tops.size === 0) {
        emptySamples += 1
      }
      if (before !== null) {
        let shared = 0
        let fell = 0
        let rose = 0
        for (const [key, top] of tops) {
          const previous = before.get(key)
          if (previous === undefined) {
            continue
          }
          shared += 1
          const delta = top - previous
          if (delta > fell) {
            fell = delta
          }
          if (-delta > rose) {
            rose = -delta
          }
        }
        if (shared === 0) {
          unsharedTransitions += 1
        } else {
          comparedFrames += 1
          if (fell > 0.6) {
            drops.push(`${fell.toFixed(1)} px at ${step}`)
          }
          if (rose > 0.6) {
            upwardPx += rose
          }
        }
      }
      before = tops
      tops = null
    }
    ticks += 1
    probe.style.height = `${1 + (ticks % 2)}px`
    if (recording) {
      requestAnimationFrame(frame)
    }
  }
  frame()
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
      await call(id, 300)
    } else if (played.play === 'quick') {
      for (const part of ['a', 'b', 'c']) {
        await call(`${id}-${part}`, 90)
        await wait(40)
      }
    } else {
      const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="160"/>'
      const url = `data:image/svg+xml,${encodeURIComponent(svg)}`
      put(id, 'assistant', [{ type: 'image-ref', url }])
    }
    // Long enough for the text to finish appearing and Thinking to stand below it.
    await wait(800)
  }
  recording = false
  observer.disconnect()
  probe.remove()
  return {
    comparedFrames,
    emptySamples,
    unsharedTransitions,
    upwardPx,
    scrollDelta: scroller.scrollTop - startScrollTop,
    drops
  }
}

// A turn plays in real time, and a cold start compiles the chat first.
test.setTimeout(90_000)

for (const width of [320, 560]) {
  test(`the page never moves the wrong way while the agent works, ${width}px`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    const id = encodeURIComponent('native-chat/viewport/scroll/NativeChatTurnScroll:turn')
    await page.goto(`/fixtures.html?theme=dark&id=${id}`)
    await page.waitForFunction(() => Reflect.has(window, 'showTurn'))
    await page.addStyleTag({ content: `#component-fixture-frame { width: ${width}px !important }` })
    const { comparedFrames, emptySamples, unsharedTransitions, upwardPx, scrollDelta, drops } =
      await page.evaluate(playTurn, TURN)
    expect(emptySamples).toBe(0)
    expect(unsharedTransitions).toBe(0)
    expect(comparedFrames).toBeGreaterThan(100)
    expect(upwardPx).toBeGreaterThan(100)
    expect(scrollDelta).toBeGreaterThan(100)
    expect(drops).toEqual([])
  })
}

/** Opens a kept page whose newest messages are late, then reads the loading text against the last row in every frame. */
async function watchLatestLine(move: { scrollUp: number } | { chipRoom: string }): Promise<{
  shiftAsTextShows: number
  gaps: number[]
}> {
  const frame = () => new Promise(requestAnimationFrame)
  const messages = Array.from({ length: 24 }, (_, index): NativeChatMessage => ({
    id: `kept-${index}`,
    role: index % 2 === 0 ? 'user' : 'assistant',
    blocks: [{ type: 'text', text: 'The importer reads each row once and checks its columns.' }],
    source: 'transcript',
    state: 'completed',
    timestamp: Date.parse('2026-12-04T09:00:00Z') + index * 30_000,
    journalPosition: { sequence: index + 1, index: 0 },
    journalRevision: 1
  }))
  const show: unknown = Reflect.get(window, 'showTurn')
  if (typeof show === 'function') {
    show({ messages, isWorking: false, readCurrent: false })
  }
  const lastRowBottom = () =>
    [...document.querySelectorAll('[data-native-chat-row-key]')].at(-1)?.getBoundingClientRect()
      .bottom ?? 0
  const textTop = () => {
    const line = document.querySelector('[data-native-chat-latest-loading]')
    const words = line && document.createTreeWalker(line, NodeFilter.SHOW_TEXT).nextNode()
    if (!words) {
      return null
    }
    const range = document.createRange()
    range.selectNode(words)
    return range.getBoundingClientRect().top
  }
  let restingAt = 0
  while (textTop() === null) {
    restingAt = lastRowBottom()
    await frame()
  }
  const shiftAsTextShows = lastRowBottom() - restingAt

  const scroller = document.querySelector('[data-native-chat-scroll]')!
  if ('scrollUp' in move) {
    scroller.scrollTop -= move.scrollUp
  } else {
    // What the worker chip sets on the message list as it appears.
    document
      .querySelector('[data-transcript-controls]')!
      .parentElement!.style.setProperty('--native-chat-worker-chip-room', move.chipRoom)
  }
  // Scrolling away takes the text off a frame later.
  const gaps: number[] = []
  for (let count = 0; count < 12; count += 1) {
    const top = textTop()
    if (top !== null) {
      gaps.push(top - lastRowBottom())
    }
    await frame()
  }
  return { shiftAsTextShows, gaps }
}

// It was drawn over the scroller and covered the last reply's buttons.
for (const move of [{ scrollUp: 10 }, { scrollUp: 30 }, { scrollUp: 48 }, { chipRoom: '26px' }]) {
  test(`the loading line clears the last message, ${JSON.stringify(move)}`, async ({ page }) => {
    const id = encodeURIComponent('native-chat/viewport/scroll/NativeChatTurnScroll:turn')
    await page.goto(`/fixtures.html?theme=dark&id=${id}`)
    await page.waitForFunction(() => Reflect.has(window, 'showTurn'))
    const { shiftAsTextShows, gaps } = await page.evaluate(watchLatestLine, move)
    expect(shiftAsTextShows).toBe(0)
    expect(gaps.length).toBeGreaterThan(0)
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(16)
  })
}
