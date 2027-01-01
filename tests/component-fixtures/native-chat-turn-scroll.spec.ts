import { expect, test } from '@playwright/test'
import type {
  NativeChatBlock,
  NativeChatMessage
} from '../../src/shared/native-chat/native-chat-types'

// PR #71605: the page fell up to 33 px each time text or a call took the live line's place.
// Allowed to move down, so left out: the fold and Stop at a turn's end, a silent reply (33 px), a
// question that opens or is answered, and a waiting message as the agent takes it (7 px).
type Step =
  | { play: 'say'; words: string; chunk?: number; thenMs?: number }
  | { play: 'think' | 'tool' | 'image' | 'quick' | 'end'; thenMs?: number }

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
async function playTurn(steps: Step[]) {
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
  const seen = { replySeen: false, thinkingSeen: false }
  let [hastyThinking, repliedAt, reply] = [0, 0, '']
  const boxOf = (at: string) => scroller.querySelector(at)?.getBoundingClientRect()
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
    const replyBox = boxOf(`[data-native-chat-row-key="${reply}"]`)
    const line = replyBox && boxOf('[data-native-chat-activity-line]')
    seen.replySeen ||= !!replyBox
    seen.thinkingSeen ||= !!line
    if (line && (performance.now() < repliedAt + 250 || replyBox.bottom > line.top + 0.6)) {
      hastyThinking += 1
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
      ;[reply, repliedAt] = [id, performance.now()]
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
    } else if (played.play === 'end') {
      Reflect.get(window, 'showTurn')({ messages: [...rows], isWorking: false })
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
    await wait(played.thenMs ?? 800)
  }
  recording = false
  observer.disconnect()
  probe.remove()
  return {
    comparedFrames,
    emptySamples,
    unsharedTransitions,
    upwardPx,
    ...seen,
    hastyThinking,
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

// A one-word reply is drawn whole at once; Thinking came straight back with it, over the reply.
const then = (words: string, thenMs?: number): Step => ({ play: 'say', words, thenMs })
const ONE_WORD_REPLIES: Record<string, Step[]> = {
  'the first, ends in 30 ms': [then('Yes.', 30), { play: 'end' }],
  'the first, ends in 150 ms': [then('Yes.', 150), { play: 'end' }],
  'after a command, ends in 150 ms': [{ play: 'tool' }, then('OK.', 150), { play: 'end' }],
  'after a thought, ends in 150 ms': [{ play: 'think' }, then('OK.', 150), { play: 'end' }],
  'work goes on': [{ play: 'tool' }, then('OK.')],
  'an image lands': [{ play: 'tool' }, then('OK.', 150), { play: 'image' }],
  'an image lands, then ends': [then('OK.', 150), { play: 'image', thenMs: 150 }, { play: 'end' }]
}
for (const [name, steps] of Object.entries(ONE_WORD_REPLIES)) {
  test(`Thinking waits for a one-word reply, ${name}`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await page.goto('/fixtures.html?id=native-chat/viewport/scroll/NativeChatTurnScroll:turn')
    await page.waitForFunction(() => Reflect.has(window, 'showTurn'))
    const played = await page.evaluate(playTurn, steps)
    expect(played).toMatchObject({ replySeen: true, hastyThinking: 0 })
    if (steps.at(-1)?.play !== 'end') {
      expect(played.thinkingSeen).toBe(true)
    }
  })
}

type Wait = { scrollUp: number } | { chipRoom: string } | { endsAfterMs: number }

/** Plays a chat's wait for its newest messages; reads the loading text against the last row in every frame. */
async function playWait(wait: Wait): Promise<{
  /** Farthest the last row stood from its place before the wait. */
  moved: number
  gaps: number[]
  /** Whether the end fade dims the text once it rests. */
  dimmed: boolean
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
  const show = (readCurrent: boolean) => {
    const showTurn: unknown = Reflect.get(window, 'showTurn')
    if (typeof showTurn === 'function') {
      showTurn({ messages, isWorking: false, readCurrent })
    }
  }
  const lastRowBottom = () =>
    [...document.querySelectorAll('[data-native-chat-row-key]')].at(-1)?.getBoundingClientRect()
      .bottom ?? 0
  const textBox = () => {
    const line = document.querySelector('[data-native-chat-latest-loading]')
    const words = line && document.createTreeWalker(line, NodeFilter.SHOW_TEXT).nextNode()
    if (!words) {
      return null
    }
    const range = document.createRange()
    range.selectNode(words)
    return range.getBoundingClientRect()
  }
  show(true)
  for (let count = 0; count < 20; count += 1) {
    await frame()
  }
  const restingAt = lastRowBottom()
  let moved = 0
  const gaps: number[] = []
  const watch = async (until: () => boolean, still = true) => {
    while (!until()) {
      const text = textBox()
      if (text) {
        gaps.push(text.top - lastRowBottom())
      }
      if (still) {
        moved = Math.max(moved, Math.abs(lastRowBottom() - restingAt))
      }
      await frame()
    }
  }
  const after = (ms: number) => {
    const end = performance.now() + ms
    return () => performance.now() > end
  }
  show(false)
  if ('endsAfterMs' in wait) {
    await watch(after(wait.endsAfterMs))
    show(true)
    // Past the text's own time on screen.
    await watch(after(700))
    return { moved, gaps, dimmed: false }
  }
  await watch(() => textBox() !== null)
  const scroller = document.querySelector('[data-native-chat-scroll]')!
  if ('scrollUp' in wait) {
    scroller.scrollTop -= wait.scrollUp
  } else {
    // What the worker chip sets on the message list as it appears.
    document
      .querySelector('[data-transcript-controls]')!
      .parentElement!.style.setProperty('--native-chat-worker-chip-room', wait.chipRoom)
  }
  // Scrolling away takes the text off a frame later.
  await watch(after(200), false)
  const fade = Number.parseFloat(
    getComputedStyle(scroller).getPropertyValue('--native-chat-dock-fade')
  )
  const clearTo = scroller.getBoundingClientRect().bottom - fade
  const fades = scroller.querySelector('[data-native-chat-latest-loading]') !== null
  return { moved, gaps, dimmed: fades && (textBox()?.bottom ?? 0) > clearTo }
}

// The loading text was drawn over the scroller and covered the last reply's buttons.
const WAITS: Wait[] = [
  { scrollUp: 0 },
  { scrollUp: 10 },
  { scrollUp: 30 },
  { scrollUp: 48 },
  { chipRoom: '26px' },
  { endsAfterMs: 150 },
  { endsAfterMs: 2000 }
]
for (const wait of WAITS) {
  test(`the loading line covers and moves nothing, ${JSON.stringify(wait)}`, async ({ page }) => {
    const id = encodeURIComponent('native-chat/viewport/scroll/NativeChatTurnScroll:turn')
    await page.goto(`/fixtures.html?theme=dark&id=${id}`)
    await page.waitForFunction(() => Reflect.has(window, 'showTurn'))
    const { moved, gaps, dimmed } = await page.evaluate(playWait, wait)
    expect(moved).toBe(0)
    expect(dimmed).toBe(false)
    // A read that ends sooner than the text's delay shows none.
    expect(gaps.length > 0).toBe(!('endsAfterMs' in wait) || wait.endsAfterMs > 400)
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(4)
  })
}

test.describe('a long translation in a narrow chat', () => {
  test.use({ locale: 'es' })
  // Message text grows to 28px while spacing stops growing at 20px.
  for (const { font, ui, line } of [
    { font: 18, ui: 18, line: 28 },
    { font: 28, ui: 20, line: 43 }
  ]) {
    test(`the loading line keeps to one whole line, ${font}px`, async ({ page }) => {
      const id = encodeURIComponent('native-chat/viewport/scroll/NativeChatTurnScroll:turn')
      await page.goto(`/fixtures.html?theme=dark&id=${id}`)
      await page.waitForFunction(() => Reflect.has(window, 'showTurn'))
      await page.addStyleTag({
        content: `#component-fixture-frame { width: 320px !important }
          .native-chat-appearance { --chat-font-size: ${font}px !important; --chat-ui-font-size: ${ui}px !important; --chat-line-height: ${line}px !important }`
      })
      await page.evaluate(playWait, { scrollUp: 0 })
      const text = page.locator('[data-native-chat-latest-loading] > div')
      await expect(text).toHaveText('Cargando los mensajes más recientes…')
      const heights = await text.evaluate((box) => ({
        shown: box.clientHeight,
        words: box.scrollHeight
      }))
      expect(heights).toEqual({ shown: line, words: line })
    })
  }
})

/** Shows and hides the loading text in a subagent's sheet while its reader stands at the very end. */
async function playSheetWait(): Promise<{
  reserve: number
  growth: number
  moved: number
  pastEnd: number
  clipped: number
}> {
  const frame = () => new Promise(requestAnimationFrame)
  const settle = async () => {
    for (let count = 0; count < 20; count += 1) {
      await frame()
    }
  }
  const messages = Array.from({ length: 24 }, (_, index): NativeChatMessage => ({
    id: `sheet-${index}`,
    role: 'assistant',
    agentId: 'helper',
    blocks: [{ type: 'text', text: 'The importer reads each row once and checks its columns.' }],
    source: 'transcript',
    state: 'completed',
    timestamp: Date.parse('2026-12-04T09:00:00Z') + index * 30_000
  }))
  const show = (readCurrent: boolean) => {
    const showTurn: unknown = Reflect.get(window, 'showTurn')
    if (typeof showTurn === 'function') {
      showTurn({ messages, isWorking: false, readCurrent, sheetAgentId: 'helper' })
    }
  }
  const text = () => document.querySelector('[data-native-chat-latest-loading] > div')
  const lastRowBottom = () =>
    [...document.querySelectorAll('[data-native-chat-row-key]')].at(-1)!.getBoundingClientRect()
      .bottom
  show(true)
  await settle()
  const scroller = document.querySelector('[data-native-chat-scroll]')!
  scroller.scrollTop = scroller.scrollHeight
  await settle()
  const restingAt = lastRowBottom()
  const height = scroller.scrollHeight
  const outer = document.querySelector('[data-native-chat-transcript-column]')!.parentElement!
  const reserve = Number.parseFloat(getComputedStyle(outer).paddingBottom)
  show(false)
  while (!text()) {
    await frame()
  }
  const growth = scroller.scrollHeight - height
  let moved = Math.abs(lastRowBottom() - restingAt)
  // A reader who keeps scrolling down reaches any height the text added.
  scroller.scrollTop = scroller.scrollHeight
  await settle()
  moved = Math.max(moved, Math.abs(lastRowBottom() - restingAt))
  const line = text()!
  const pastEnd = line.getBoundingClientRect().bottom - scroller.getBoundingClientRect().bottom
  const clipped = line.scrollHeight - line.clientHeight
  show(true)
  while (text()) {
    await frame()
  }
  await settle()
  moved = Math.max(moved, Math.abs(lastRowBottom() - restingAt))
  return { reserve, growth, moved, pastEnd, clipped }
}

// The sheet's end padding grew slower than message text, so above 13px the loading text reached past it.
for (const locale of ['en', 'es']) {
  test.describe(`a subagent's sheet, ${locale}`, () => {
    test.use({ locale })
    for (const { font, ui, line, reserve } of [
      { font: 13, ui: 14, line: 20, reserve: 24 },
      { font: 18, ui: 18, line: 28, reserve: 33.14 },
      { font: 28, ui: 20, line: 43, reserve: 48.71 }
    ]) {
      test(`the loading line adds no height, ${font}px`, async ({ page }) => {
        const id = encodeURIComponent('native-chat/viewport/scroll/NativeChatTurnScroll:turn')
        await page.goto(`/fixtures.html?theme=dark&id=${id}`)
        await page.waitForFunction(() => Reflect.has(window, 'showTurn'))
        await page.addStyleTag({
          content: `#component-fixture-frame { width: 320px !important }
            .native-chat-appearance { --chat-font-size: ${font}px !important; --chat-ui-font-size: ${ui}px !important; --chat-line-height: ${line}px !important }`
        })
        const played = await page.evaluate(playSheetWait)
        expect(played).toMatchObject({ growth: 0, moved: 0, clipped: 0 })
        expect(played.pastEnd).toBeLessThan(1)
        expect(played.reserve).toBeCloseTo(reserve, 1)
      })
    }
  })
}

test('pasting plain text replaces the draft with both lines', async ({ page }) => {
  await page.goto('/fixtures.html?id=native-chat/composer/editor/NativeChatBotMentionPill:picked')
  const draft = page.getByRole('textbox')
  await draft.selectText()
  await draft.evaluate((input) => {
    const clipboardData = new DataTransfer()
    clipboardData.setData('text/plain', 'first line\r\nsecond line')
    input.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true })
    )
  })
  await expect(draft).toHaveText(/^first line\n+second line$/, { useInnerText: true })
})

test('reply links keep their destinations and linked images open in preview', async ({ page }) => {
  await page.goto(
    '/fixtures.html?id=native-chat/links/previews/NativeChatBareReferenceMenu:replyLinks'
  )
  await expect(page.getByRole('link', { name: '#123', exact: true })).toHaveAttribute(
    'href',
    'https://github.com/upstream-org/checkout/issues/123'
  )
  await expect(page.getByRole('link', { name: 'bold and plain', exact: true })).toHaveAttribute(
    'href',
    'https://example.com/docs'
  )
  const diagram = page.getByRole('button', { name: /Diagram/ })
  await page.context().route('https://example.com/**', (route) => route.fulfill({ body: '' }))
  const opened = page.context().waitForEvent('page')
  await diagram.click({ button: 'middle' })
  await expect(await opened).toHaveURL('https://example.com/build')
  await diagram.click()
  await expect(page.getByRole('dialog').getByRole('img')).toBeVisible()
})
