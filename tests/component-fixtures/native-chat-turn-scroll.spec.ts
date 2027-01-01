import { expect, test } from '@playwright/test'
import type {
  NativeChatBlock,
  NativeChatMessage
} from '../../src/shared/native-chat/native-chat-types'
import type { NativeChatTurnActivity } from '#shared/native-chat/transcript/turns/native-chat-turn-activity'
import {
  COMPACTING,
  COMPACTING_GAPS,
  ENDING_TURNS,
  LIVE_LINES,
  SHORT_REPLIES,
  THINKING_RETURNS,
  TURN,
  TURNS,
  WAITS,
  playSheetWait,
  playWait,
  type Step
} from './native-chat-turn-scroll-scenarios'

// PR #71605: the page fell up to 33 px each time text or a call took the live line's place.
// Allowed to move down, so left out: the fold and Stop at a turn's end, a retry as it clears, a
// question that opens or is answered, and a waiting message as the agent takes it (7 px).

/** Plays the turn and lists each time a row on screen moved down from one painted frame to the next. */
async function playTurn({ steps, opensFold }: { steps: Step[]; opensFold: boolean }): Promise<{
  comparedFrames: number
  emptySamples: number
  unsharedTransitions: number
  upwardPx: number
  scrollDelta: number
  drops: string[]
  /** The most empty space seen under the last thing drawn, while the agent works and after. */
  workingSpace: number
  restingSpace: number
  lostThoughtFrames: number
  /** The most of a row that the one below it, backdrop included, covered in any painted frame of each step. */
  overlaps: string[]
  /** Painted frames with a live line, so that `overlaps` cannot be empty for want of one. */
  liveLineFrames: number
  /** From the end of each reply's last block to the command under it, as the agent works. */
  commandGaps: number[]
  /** The same once the turn ends, with its fold opened. */
  settledGaps: number[]
  /** How long Thinking took to return to rest after a row landed above it. */
  thinkingReturns: { step: string; ms: number }[]
}> {
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
  const rows: NativeChatMessage[] = []
  let isWorking = true
  let turnActivity: NativeChatTurnActivity | null = null
  const show = (working = isWorking) => {
    const showTurn: unknown = Reflect.get(window, 'showTurn')
    if (typeof showTurn === 'function') {
      showTurn({ messages: [...rows], isWorking: working, turnActivity })
    }
  }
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
    show(id !== 'earlier')
  }
  const call = async (id: string, ms: number, name = 'Bash') => {
    const block = {
      type: 'tool-call' as const,
      name,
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
  let foldsBefore = 0
  let folds = 0
  let ticks = 0
  let comparedFrames = 0
  let emptySamples = 0
  let unsharedTransitions = 0
  let upwardPx = 0
  let step = ''
  let workingSpace = 0
  let restingSpace = 0
  let readsThought = false
  let waiting = ''
  let lostThoughtFrames = 0
  const overlaps = new Map<string, number>()
  let covered = 0
  let hasLiveLine = false
  let liveLineFrames = 0
  let lastReply: string | null = null
  const replies: string[] = []
  const commandGaps: number[] = []
  const thinkingReturns: { step: string; ms: number }[] = []
  let returnWatch: { step: string; movedAt: number | null; waitForReveal: boolean } | null = null
  const bottomGap = () => scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop
  const commandGap = (reply: string) => {
    const lastBlock = scroller.querySelector(
      `[data-native-chat-find-entry="${reply}"] > :last-child`
    )!
    const command = [...column.querySelectorAll('[data-native-chat-tool-run-state]')].find(
      (each) => lastBlock.compareDocumentPosition(each) & Node.DOCUMENT_POSITION_FOLLOWING
    )!
    return command.getBoundingClientRect().top - lastBlock.getBoundingClientRect().bottom
  }
  const THOUGHT = 'Look at the reader first.'
  const column = document.querySelector('[data-native-chat-transcript-column]')!
  const spaceBelow = () => {
    const drawn = [
      ...column.querySelectorAll(
        '[data-native-chat-row-key], [data-native-chat-activity-line], [data-native-chat-message-id]'
      )
    ].map((each) => each.getBoundingClientRect().bottom)
    return column.getBoundingClientRect().bottom - Math.max(...drawn)
  }
  /** Where a row starts to paint, its backdrop included. */
  const paintedTop = (row: Element) => {
    const backdrop = getComputedStyle(row, '::before')
    const reach = backdrop.content === 'none' ? 0 : Number.parseFloat(backdrop.top) || 0
    return row.getBoundingClientRect().top + Math.min(0, reach)
  }
  const readOverlap = () => {
    const drawn = [
      ...column.querySelectorAll('[data-native-chat-row-key], [data-native-chat-activity-line]')
    ]
    covered = 0
    for (const [index, row] of drawn.entries()) {
      const above = drawn[index - 1]
      if (above && !above.contains(row)) {
        covered = Math.max(covered, above.getBoundingClientRect().bottom - paintedTop(row))
      }
    }
    hasLiveLine = column.querySelector('[data-native-chat-activity-line]') !== null
  }
  // Reads in the render step, after the page's own size observers and right before the paint. Read
  // later, a commit not painted yet looks like a jump. Sizes those observers change deliver again.
  const read = () => {
    const box = scroller.getBoundingClientRect()
    const next = new Map<string, number>()
    for (const row of scroller.querySelectorAll<HTMLElement>('[data-native-chat-row-key]')) {
      const key = row.dataset.nativeChatRowKey
      // A waiting message stays under the live end, so whatever arrives above pushes it down.
      if (!key || key === waiting) {
        continue
      }
      const { top, bottom } = row.getBoundingClientRect()
      if (bottom > box.top && top < box.bottom) {
        next.set(key, top)
      }
    }
    tops = next
    readOverlap()
    folds = column.querySelectorAll(
      'button[data-native-chat-turn-status="settled"][aria-expanded="false"]'
    ).length
    if (readsThought && !column.textContent.includes(THOUGHT)) {
      lostThoughtFrames += 1
    }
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
      if (covered > 0.6) {
        overlaps.set(step, Math.max(covered, overlaps.get(step) ?? 0))
      }
      liveLineFrames += hasLiveLine ? 1 : 0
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
          // The fold takes rows out; only that may bring the page down once the turn ends.
          if (fell > 0.6 && folds === foldsBefore) {
            drops.push(`${fell.toFixed(1)} px at ${step}`)
          }
          if (rose > 0.6) {
            upwardPx += rose
          }
        }
      }
      before = tops
      foldsBefore = folds
      tops = null
    }
    if (returnWatch) {
      const box = column.querySelector('[data-native-chat-activity-line]')?.getBoundingClientRect()
      const gap = bottomGap()
      // Only a text reply intentionally hides Thinking while words reveal; other rows time displacement even if Thinking is absent.
      const ready = !returnWatch.waitForReveal || Boolean(box)
      returnWatch.movedAt ??= ready && gap > 5 ? performance.now() : null
      const inView = box && box.bottom <= scroller.getBoundingClientRect().bottom + 1
      if (inView && returnWatch.movedAt !== null && gap <= 1) {
        const ms = performance.now() - returnWatch.movedAt
        thinkingReturns.push({ step: returnWatch.step, ms })
        returnWatch = null
      }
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
    const line = column.querySelector('[data-native-chat-activity-line]')
    const watches = ['roster', 'image', 'compacted', 'say'].includes(played.play)
    returnWatch =
      watches && bottomGap() <= 1 && line?.textContent?.includes('Thinking')
        ? { step, movedAt: null, waitForReveal: played.play === 'say' }
        : null
    if (played.play === 'say') {
      lastReply = id
      for (let end = played.chunk ?? 60; end < played.words.length; end += played.chunk ?? 60) {
        put(id, 'assistant', text(played.words.slice(0, end)), 'running')
        await wait(played.holdAt !== undefined && end >= played.holdAt ? 600 : 50)
      }
      put(id, 'assistant', text(played.words))
    } else if (played.play === 'think') {
      put(id, 'reasoning', text(THOUGHT), 'running')
      await wait(300)
      if (played.open) {
        document.querySelector<HTMLElement>('[data-native-chat-activity-line] button')!.click()
        await wait(500)
        readsThought = true
      }
      put(id, 'reasoning', text(THOUGHT))
    } else if (played.play === 'open-run') {
      document.querySelector<HTMLElement>('[data-native-chat-tool-run-state="live"]')!.click()
    } else if (played.play === 'queue') {
      waiting = id
      rows.push({
        id,
        role: 'user',
        blocks: text('And the writer?'),
        source: 'transcript',
        timestamp: Date.now(),
        unsent: true
      })
      show()
    } else if (played.play === 'scroll-away') {
      scroller.dispatchEvent(new WheelEvent('wheel', { deltaY: -60, bubbles: true }))
      scroller.scrollTop -= 60
      // The reader's own scroll is no jump.
      before = null
      tops = null
    } else if (played.play === 'end') {
      isWorking = false
      show()
    } else if (played.play === 'agent') {
      await call(id, 300, 'spawn_agent')
      // Past the second in which a pause is too short to show.
      await wait(400)
    } else if (played.play === 'roster') {
      const agents = [{ id: 'helper', label: 'helper', state: 'completed' as const }]
      put(id, 'assistant', [{ type: 'subagent-group', groupId: id, agents }])
    } else if (played.play === 'task') {
      const task = { taskId: id, kind: 'command', label: 'dev server', state: 'working' } as const
      put(id, 'assistant', [{ type: 'background-task', ...task }])
    } else if (played.play === 'compact') {
      turnActivity = { kind: 'description', text: 'Compacting the conversation' }
      show()
    } else if (played.play === 'compacted') {
      turnActivity = null
      put(id, 'system', [{ type: 'text', text: 'Context compacted', presentation: 'compaction' }])
    } else if (played.play === 'tool') {
      turnActivity = null
      await call(id, 300)
    } else if (played.play === 'quick') {
      for (let part = 0; part < (played.calls ?? 3); part += 1) {
        await call(`${id}-${part}`, 90)
        await wait(40)
      }
    } else {
      const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="160"/>'
      const url = `data:image/svg+xml,${encodeURIComponent(svg)}`
      put(id, 'assistant', [{ type: 'image-ref', url }])
    }
    if (played.play === 'say' && played.thenMs !== undefined) {
      await wait(played.thenMs)
      continue
    }
    // Long enough for the text to finish appearing and Thinking to stand below it.
    await wait(800)
    // Rows glide into place, so their room is read at rest.
    let space = spaceBelow()
    for (let last = Number.NaN; last !== space; space = spaceBelow()) {
      last = space
      await wait(60)
    }
    if (returnWatch?.movedAt !== null && returnWatch) {
      thinkingReturns.push({ step: returnWatch.step, ms: performance.now() - returnWatch.movedAt })
    }
    returnWatch = null
    workingSpace = Math.max(workingSpace, isWorking ? space : 0)
    if (played.play === 'tool' && lastReply !== null) {
      replies.push(lastReply)
      commandGaps.push(commandGap(lastReply))
      lastReply = null
    } else if (!['say', 'think', 'compact', 'compacted'].includes(played.play)) {
      lastReply = null
    }
  }
  isWorking = false
  show()
  recording = false
  await wait(600)
  restingSpace = spaceBelow()
  if (opensFold) {
    const bars = [...column.querySelectorAll<HTMLElement>('button[data-native-chat-turn-status]')]
    bars.at(-1)!.click()
    await wait(600)
  }
  const settledGaps = opensFold ? replies.map(commandGap) : []
  observer.disconnect()
  probe.remove()
  return {
    comparedFrames,
    emptySamples,
    unsharedTransitions,
    upwardPx,
    scrollDelta: scroller.scrollTop - startScrollTop,
    drops,
    workingSpace,
    restingSpace,
    lostThoughtFrames,
    overlaps: [...overlaps].map(([at, px]) => `${px.toFixed(1)} px at ${at}`),
    liveLineFrames,
    commandGaps,
    settledGaps,
    thinkingReturns
  }
}

// A turn plays in real time, and a cold start compiles the chat first.
test.setTimeout(90_000)

type Setting = { width: number; reducedMotion?: 'reduce'; fontSize?: number }
const SETTINGS: Setting[] = [{ width: 320 }, { width: 560 }]

for (const [name, steps] of Object.entries(TURNS)) {
  const settings: Setting[] =
    steps === LIVE_LINES
      ? SETTINGS.flatMap((each) => [13, 28].map((fontSize) => ({ ...each, fontSize })))
      : [...SETTINGS]
  if (steps.at(-1)?.play === 'end') {
    // Reduced motion folds a turn without the snapshot that otherwise holds it open.
    settings.push(...SETTINGS.map((each) => ({ ...each, reducedMotion: 'reduce' as const })))
  }
  if (name === 'a thought, then one-line replies' || steps === COMPACTING) {
    // Above 20px, message text outgrows the spacing around it.
    settings.push({ width: 320, fontSize: 18 }, { width: 320, fontSize: 28 })
  }
  for (const setting of settings) {
    test(`the page never moves the wrong way, ${name}, ${JSON.stringify(setting)}`, async ({
      page
    }) => {
      await page.emulateMedia({ reducedMotion: setting.reducedMotion ?? 'no-preference' })
      const id = encodeURIComponent('native-chat/viewport/scroll/NativeChatTurnScroll:turn')
      await page.goto(`/fixtures.html?theme=dark&id=${id}`)
      await page.waitForFunction(() => Reflect.has(window, 'showTurn'))
      await page.addStyleTag({
        content: `#component-fixture-frame { width: ${setting.width}px !important }`
      })
      if (setting.fontSize !== undefined) {
        await page.evaluate((size) => {
          const setSize: unknown = Reflect.get(window, 'setChatFontSize')
          if (typeof setSize === 'function') {
            setSize(size)
          }
        }, setting.fontSize)
      }
      const endings = ENDING_TURNS.find((turn) => turn.steps === steps)
      const played = await page.evaluate(playTurn, { steps, opensFold: endings !== undefined })
      expect(played.emptySamples).toBe(0)
      expect(played.unsharedTransitions).toBe(0)
      expect(played.comparedFrames).toBeGreaterThan(40)
      if (steps === TURN) {
        expect(played.upwardPx).toBeGreaterThan(100)
        expect(played.scrollDelta).toBeGreaterThan(100)
      }
      expect(played.drops).toEqual([])
      expect(played.lostThoughtFrames).toBe(0)
      expect(played.overlaps).toEqual([])
      expect(played.workingSpace).toBeLessThanOrEqual(played.restingSpace + 0.6)
      if (endings) {
        expect(played.commandGaps).toEqual(endings.gaps)
        expect(played.settledGaps).toEqual(endings.gaps)
      } else if (steps === COMPACTING) {
        expect(played.commandGaps.length).toBeGreaterThan(0)
        expect(played.commandGaps.map((gap) => Math.round(gap * 10) / 10)).toEqual(
          COMPACTING_GAPS.get(setting.fontSize ?? 14)
        )
      } else if (!steps.some((step) => step.play === 'say' && step.words.includes('```'))) {
        // A reply of any length stands equally far above its command.
        expect(Math.max(...played.commandGaps) - Math.min(...played.commandGaps)).toBeLessThan(0.6)
      }
      if (steps === LIVE_LINES) {
        expect(played.liveLineFrames).toBeGreaterThan(100)
      }
      if (steps === SHORT_REPLIES) {
        expect(played.commandGaps).toHaveLength(5)
      }
      expect(played.thinkingReturns.filter((ret) => ret.ms > 400)).toEqual([])
      if (steps === THINKING_RETURNS) {
        expect(played.thinkingReturns).toHaveLength(4)
      }
    })
  }
}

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
