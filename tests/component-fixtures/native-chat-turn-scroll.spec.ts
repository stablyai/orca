import { expect, test } from '@playwright/test'
import type {
  NativeChatBlock,
  NativeChatMessage
} from '../../src/shared/native-chat/native-chat-types'
import type { NativeChatTurnActivity } from '#shared/native-chat/transcript/turns/native-chat-turn-activity'

// PR #71605: the page fell up to 33 px each time text or a call took the live line's place.
// Allowed to move down, so left out: the fold and Stop at a turn's end, a retry as it clears, a
// question that opens or is answered, and a waiting message as the agent takes it (7 px).
type Step =
  | { play: 'say'; words: string; chunk?: number; holdAt?: number; thenMs?: number; rests?: true }
  | { play: 'think'; open?: true }
  | { play: 'quick'; calls?: number }
  | { play: 'tool' | 'agent' | 'roster' | 'task' | 'compact' | 'compacted' }
  | { play: 'image'; thenMs?: number }
  | { play: 'open-run' | 'scroll-away' | 'queue' | 'end' }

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

const CODE = '```ts\nconst a = 1\n```\n'
const p = (play: Exclude<Step['play'], 'say' | 'quick'>): Step => ({ play })
const [think, tool, end, roster] = [p('think'), p('tool'), p('end'), p('roster')] as const
const [cmp, compacted] = [p('compact'), p('compacted')] as const
const r = (words: string, thenMs?: number): Step => ({ play: 'say', words, thenMs })
const ok = say('OK.')
const seq = (...parts: Step[][]): Step[] => parts.flat()
// A working reply was as tall as Thinking even with a row below it, 6 px more than a longer one gets.
const SHORT_REPLIES = seq(
  [r('Checking.'), tool, r('Checking again.', 0), tool, r('Once more.', 250), tool],
  [say(PARAGRAPH.repeat(2)), tool, r('Asking a helper.'), roster, r('Thinking it over.')],
  [think, tool, r('Reading on.'), p('queue'), tool, r('Done.'), end]
)
// A list, heading, quote, table or code block has its own margin below it, which the gap must take in, not add to.
// In two turns, so that every row of an opened one is mounted.
const endTurn = (...list: [string, number][]) => ({
  gaps: list.map(([, gap]) => gap),
  steps: [...list.flatMap(([words]) => [r(words), tool]), end]
})
const ENDING_TURNS = [
  endTurn(['Plain words.', 8], ['- one\n- two', 10], ['1. one\n2. two', 10], ['# Title', 10]),
  endTurn(['> A quote.', 12], ['| a | b |\n|---|---|\n| 1 | 2 |', 12], [CODE, 12])
]
// A compaction can end with no finished row before the next command.
const COMPACTING = [say(), r('Checking.'), cmp, tool, r('- one\n- two'), cmp, compacted, tool]
// By text size. The second takes in the finished "Context compacted" row.
const COMPACT_GAPS: Record<number, number[]> = { 14: [8, 78], 18: [10.3, 102.5], 28: [11.4, 168.8] }
// The live line stayed pinned over the row above it while the page rose to make room.
const LIVE_LINES = seq(
  [r("I'll check the existing utilities, then run the tests."), think, say(), think],
  [r('- one\n- two'), think, r(CODE), think, tool, roster, think, r('Running them now.'), tool]
)
const CHECKING: Step = { play: 'say', words: 'Checking.', rests: true }
const THINKING_RETURNS = [CHECKING, roster, p('image'), compacted, r('Running them now.')]
const SHORT_THOUGHTS = [think, say('OK.', 2), think, r('Done.'), tool, say(), think, tool]
const FENCE_HOLD: Step = { play: 'say', words: CODE, chunk: 3, holdAt: 6 }
const IMAGE_150: Step = { play: 'image', thenMs: 150 }
const TURNS: Record<string, Step[]> = {
  'Thinking returns after rows land above it': THINKING_RETURNS,
  'live lines under every kind of row': LIVE_LINES,
  'plain, list and heading endings': ENDING_TURNS[0]!.steps,
  'quote, table and code endings': ENDING_TURNS[1]!.steps,
  'compacting under a reply': COMPACTING,
  'one-line replies above commands': SHORT_REPLIES,
  'mixed turn': TURN,
  'a thought, then one-line replies': SHORT_THOUGHTS,
  'a reply that opens on a fence and stops': [think, FENCE_HOLD, tool],
  'text, a thought, then calls': [say(), think, tool, tool, think, tool],
  'an opened group through pauses': [tool, p('open-run'), think, tool, think, ok],
  'ten quick calls': [say(), { play: 'quick', calls: 10 }, ok],
  'an opened thought, then the first call': [{ play: 'think', open: true }, tool, tool],
  'thoughts under a subagent row after a command': [tool, roster, think, think],
  'thoughts under a background task after a command': [tool, p('task'), think, think],
  'subagent calls': [p('agent'), p('agent'), tool],
  'a silent first reply': [say('NO_REPLY', 3), end],
  'a silent reply after a call': [tool, say('NO_REPLY', 3), end],
  'a silent reply after a thought': [think, say('NO_REPLY', 3), end],
  'a queued message below': [think, p('queue'), tool, think, tool, ok],
  'a finished reply held until the fold': [tool, ok, end],
  'a call under code, held until the fold': [say(CODE), tool, ok, end],
  'a call under code, read from further up': [say(), say(CODE), tool, ok, p('scroll-away'), end]
}
// Drawn whole at once; Thinking came straight back with it, over the reply.
const ONE_WORD_REPLIES: Record<string, Step[]> = {
  'a one-word first reply, ends in 30 ms': [r('Yes.', 30), end],
  'a one-word first reply, ends in 150 ms': [r('Yes.', 150), end],
  'a one-word reply after a call, ends in 150 ms': [tool, r('OK.', 150), end],
  'a one-word reply after a thought, ends in 150 ms': [think, r('OK.', 150), end],
  'a one-word reply, then more work': [tool, ok],
  'an image lands under a one-word reply': [tool, r('OK.', 150), p('image')],
  'an image lands under a one-word reply, then ends': [r('OK.', 150), IMAGE_150, end]
}

/** Plays the turn and lists each time a row on screen moved down from one painted frame to the next. */
async function playTurn({ steps, opensFold }: { steps: Step[]; opensFold: boolean }) {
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
  let [foldsBefore, folds, covered] = [0, 0, 0]
  let [ticks, comparedFrames, emptySamples, unsharedTransitions, upwardPx] = [0, 0, 0, 0, 0]
  let step = ''
  const seen = { replySeen: false, thinkingSeen: false, hastyThinking: 0 }
  let repliedAt = 0
  const m = { workingSpace: 0, restingSpace: 0, lostThoughtFrames: 0, liveLineFrames: 0 }
  let [readsThought, hasLiveLine] = [false, false]
  let waiting = ''
  let lastReply: string | null = null
  const overlaps = new Map<string, number>()
  const [replies, commandGaps]: [string[], number[]] = [[], []]
  const thinkingReturns: { step: string; ms: number }[] = []
  let returnWatch: { step: string; movedAt: number | null; waitForReveal: boolean } | null = null
  const THOUGHT = 'Look at the reader first.'
  const ROW_SEL = '[data-native-chat-row-key],[data-native-chat-activity-line]'
  const column = document.querySelector('[data-native-chat-transcript-column]')!
  const bottomGap = () => scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop
  const commandGap = (reply: string) => {
    const last = scroller.querySelector(`[data-native-chat-find-entry="${reply}"] > :last-child`)!
    const cmd = [...column.querySelectorAll('[data-native-chat-tool-run-state]')].find(
      (each) => last.compareDocumentPosition(each) & Node.DOCUMENT_POSITION_FOLLOWING
    )!
    return cmd.getBoundingClientRect().top - last.getBoundingClientRect().bottom
  }
  const thinkingRests = () => {
    const line = column.querySelector('[data-native-chat-activity-line]')
    return bottomGap() <= 1 && line?.textContent?.includes('Thinking') === true
  }
  const spaceBelow = () => {
    const bottoms = [...column.querySelectorAll(`${ROW_SEL},[data-native-chat-message-id]`)].map(
      (el) => el.getBoundingClientRect().bottom
    )
    return column.getBoundingClientRect().bottom - Math.max(...bottoms)
  }
  const readOverlap = () => {
    const drawn = [...column.querySelectorAll(ROW_SEL)]
    covered = 0
    for (const [index, row] of drawn.entries()) {
      const above = drawn[index - 1]
      if (above && !above.contains(row)) {
        const bg = getComputedStyle(row, '::before')
        const reach = bg.content === 'none' ? 0 : Number.parseFloat(bg.top) || 0
        const top = row.getBoundingClientRect().top + Math.min(0, reach)
        covered = Math.max(covered, above.getBoundingClientRect().bottom - top)
      }
    }
    hasLiveLine = column.querySelector('[data-native-chat-activity-line]') !== null
    const reply = lastReply && column.querySelector(`[data-native-chat-row-key="${lastReply}"]`)
    seen.replySeen ||= !!reply
    seen.thinkingSeen ||= seen.replySeen && hasLiveLine
    if (reply && hasLiveLine && performance.now() < repliedAt + 250) {
      seen.hastyThinking += 1
    }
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
      m.lostThoughtFrames += 1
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
      m.liveLineFrames += hasLiveLine ? 1 : 0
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
    const watches = ['roster', 'image', 'compacted', 'say'].includes(played.play)
    returnWatch =
      watches && thinkingRests()
        ? { step, movedAt: null, waitForReveal: played.play === 'say' }
        : null
    if (played.play === 'say') {
      ;[lastReply, repliedAt] = [id, performance.now()]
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
      const base = { id, role: 'user', source: 'transcript', unsent: true } as const
      rows.push({ ...base, blocks: text('And the writer?'), timestamp: Date.now() })
      show()
    } else if (played.play === 'scroll-away') {
      scroller.dispatchEvent(new WheelEvent('wheel', { deltaY: -60, bubbles: true }))
      scroller.scrollTop -= 60
      // The reader's own scroll is no jump.
      before = tops = null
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
    if ('thenMs' in played && played.thenMs !== undefined) {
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
    // A one-word reply holds Thinking back; the next row is timed only from where it rests.
    const rests = played.play === 'say' && played.rests
    for (let tries = 0; rests && tries < 25 && !thinkingRests(); tries += 1) {
      await wait(60)
    }
    if (returnWatch?.movedAt !== null && returnWatch) {
      thinkingReturns.push({ step: returnWatch.step, ms: performance.now() - returnWatch.movedAt })
    }
    returnWatch = null
    m.workingSpace = Math.max(m.workingSpace, isWorking ? space : 0)
    if (played.play === 'tool' && lastReply !== null) {
      replies.push(lastReply)
      commandGaps.push(commandGap(lastReply))
    }
    if (!['say', 'think', 'compact', 'compacted'].includes(played.play)) {
      lastReply = null
    }
  }
  isWorking = false
  show()
  recording = false
  await wait(600)
  m.restingSpace = spaceBelow()
  if (opensFold) {
    ;[...column.querySelectorAll<HTMLElement>('button[data-native-chat-turn-status]')]
      .at(-1)!
      .click()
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
    ...m,
    ...seen,
    overlaps: [...overlaps].map(([at, px]) => `${px.toFixed(1)} px at ${at}`),
    commandGaps,
    settledGaps,
    thinkingReturns
  }
}

// A turn plays in real time, and a cold start compiles the chat first.
test.setTimeout(90_000)

type Setting = { width: number; reducedMotion?: 'reduce'; fontSize?: number }
const SETTINGS: Setting[] = [{ width: 320 }, { width: 560 }]

for (const [name, steps] of Object.entries({ ...TURNS, ...ONE_WORD_REPLIES })) {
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
      expect(played).toMatchObject({ emptySamples: 0, unsharedTransitions: 0, drops: [] })
      expect(played).toMatchObject({ lostThoughtFrames: 0, overlaps: [], hastyThinking: 0 })
      if (name in ONE_WORD_REPLIES) {
        const ongoing = steps.at(-1)?.play !== 'end'
        expect(played).toMatchObject({ replySeen: true, ...(ongoing && { thinkingSeen: true }) })
      }
      expect(played.comparedFrames).toBeGreaterThan(40)
      if (steps === TURN) {
        expect(played.upwardPx).toBeGreaterThan(100)
        expect(played.scrollDelta).toBeGreaterThan(100)
      }
      expect(played.workingSpace).toBeLessThanOrEqual(played.restingSpace + 0.6)
      if (endings) {
        expect([played.commandGaps, played.settledGaps]).toEqual([endings.gaps, endings.gaps])
      } else if (steps === COMPACTING) {
        expect(played.commandGaps.map((gap) => Math.round(gap * 10) / 10)).toEqual(
          COMPACT_GAPS[setting.fontSize ?? 14]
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
