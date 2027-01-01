import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'

export type Step =
  /** `holdAt`: the reply stops arriving there for a while. `thenMs`: the next step comes this soon after. */
  | { play: 'say'; words: string; chunk?: number; holdAt?: number; thenMs?: number }
  /** `open`: the reader opens the live Thinking line, whose words must then stay on screen. */
  | { play: 'think'; open?: true }
  | { play: 'quick'; calls?: number }
  | {
      play:
        | 'tool'
        | 'agent'
        | 'roster'
        | 'task'
        | 'image'
        | 'compact'
        | 'compacted'
        | 'open-run'
        | 'scroll-away'
        | 'queue'
        | 'end'
    }

const PARAGRAPH =
  'The importer reads each row once, checks its columns and writes the result to the new table. '
const say = (words = PARAGRAPH.repeat(3), chunk?: number, holdAt?: number): Step => ({
  play: 'say',
  words,
  chunk,
  holdAt
})

export const TURN: Step[] = [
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
const think: Step = { play: 'think' }
const tool: Step = { play: 'tool' }
const shortReply = (words: string, thenMs?: number): Step => ({ play: 'say', words, thenMs })
// A working reply was as tall as Thinking even with a row below it, 6 px more than a longer one gets.
export const SHORT_REPLIES: Step[] = [
  shortReply('Checking.'),
  tool,
  shortReply('Checking again.', 0),
  tool,
  shortReply('Once more.', 250),
  tool,
  say(PARAGRAPH.repeat(2)),
  tool,
  shortReply('Asking a helper.'),
  { play: 'roster' },
  shortReply('Thinking it over.'),
  think,
  tool,
  shortReply('Reading on.'),
  { play: 'queue' },
  tool,
  shortReply('Done.'),
  { play: 'end' }
]
// A list, heading, quote, table or code block has its own margin below it, which the gap must take in, not add to.
const ENDINGS: { words: string; gap: number }[] = [
  { words: 'Plain words.', gap: 8 },
  { words: '- one\n- two', gap: 10 },
  { words: '1. one\n2. two', gap: 10 },
  { words: '# Title', gap: 10 },
  { words: '> A quote.', gap: 12 },
  { words: '| a | b |\n|---|---|\n| 1 | 2 |', gap: 12 },
  { words: CODE, gap: 12 }
]
// In two turns, so that every row of an opened one is mounted.
export const ENDING_TURNS = [ENDINGS.slice(0, 4), ENDINGS.slice(4)].map((endings) => ({
  gaps: endings.map(({ gap }) => gap),
  steps: [
    ...endings.flatMap(({ words }) => [shortReply(words), tool]),
    { play: 'end' }
  ] satisfies Step[]
}))
const compact: Step = { play: 'compact' }
const compacted: Step = { play: 'compacted' }
// A compaction can end with no finished row before the next command.
export const COMPACTING: Step[] = [
  say(),
  shortReply('Checking.'),
  compact,
  tool,
  shortReply('- one\n- two'),
  compact,
  compacted,
  tool
]
// By text size. The second takes in the finished "Context compacted" row.
export const COMPACTING_GAPS = new Map([
  [14, [8, 78]],
  [18, [10.3, 102.5]],
  [28, [11.4, 168.8]]
])
// The live line stayed pinned over the row above it while the page rose to make room.
export const LIVE_LINES: Step[] = [
  shortReply("I'll check the existing utilities, then run the tests."),
  think,
  say(),
  think,
  shortReply('- one\n- two'),
  think,
  shortReply(CODE),
  think,
  tool,
  { play: 'roster' },
  think,
  shortReply('Running them now.'),
  tool
]
export const THINKING_RETURNS: Step[] = [
  shortReply('Checking.'),
  { play: 'roster' },
  { play: 'image' },
  compacted,
  shortReply('Running them now.')
]
export const TURNS: Record<string, Step[]> = {
  'Thinking returns after rows land above it': THINKING_RETURNS,
  'live lines under every kind of row': LIVE_LINES,
  'plain, list and heading endings': ENDING_TURNS[0]!.steps,
  'quote, table and code endings': ENDING_TURNS[1]!.steps,
  'compacting under a reply': COMPACTING,
  'one-line replies above commands': SHORT_REPLIES,
  'mixed turn': TURN,
  'a thought, then one-line replies': [
    think,
    say('OK.', 2),
    think,
    say('Done.'),
    tool,
    say(),
    think,
    tool
  ],
  'a reply that opens on a fence and stops': [think, say('```ts\nconst a = 1\n```\n', 3, 6), tool],
  'text, a thought, then calls': [say(), think, tool, tool, think, tool],
  'an opened group through pauses': [tool, { play: 'open-run' }, think, tool, think, say('OK.')],
  'ten quick calls': [say(), { play: 'quick', calls: 10 }, say('OK.')],
  'an opened thought, then the first call': [{ play: 'think', open: true }, tool, tool],
  'thoughts under a subagent row after a command': [tool, { play: 'roster' }, think, think],
  'thoughts under a background task after a command': [tool, { play: 'task' }, think, think],
  'subagent calls': [{ play: 'agent' }, { play: 'agent' }, tool],
  'a silent first reply': [say('NO_REPLY', 3)],
  'a silent reply after a call': [tool, say('NO_REPLY', 3)],
  'a silent reply after a thought': [think, say('NO_REPLY', 3)],
  'a queued message below': [think, { play: 'queue' }, tool, think, tool, say('OK.')],
  'a finished reply held until the fold': [tool, say('OK.'), { play: 'end' }],
  'a call under code, held until the fold': [say(CODE), tool, say('OK.'), { play: 'end' }],
  'a call under code, read from further up': [
    say(),
    say(CODE),
    tool,
    say('OK.'),
    { play: 'scroll-away' },
    { play: 'end' }
  ]
}

export type Wait = { scrollUp: number } | { chipRoom: string } | { endsAfterMs: number }

// The loading text was drawn over the scroller and covered the last reply's buttons.
export const WAITS: Wait[] = [
  { scrollUp: 0 },
  { scrollUp: 10 },
  { scrollUp: 30 },
  { scrollUp: 48 },
  { chipRoom: '26px' },
  { endsAfterMs: 150 },
  { endsAfterMs: 2000 }
]

/** Plays a chat's wait for its newest messages; reads the loading text against the last row in every frame. */
export async function playWait(wait: Wait): Promise<{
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

/** Shows and hides the loading text in a subagent's sheet while its reader stands at the very end. */
export async function playSheetWait(): Promise<{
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
