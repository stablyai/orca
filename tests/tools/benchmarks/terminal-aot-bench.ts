// Run pnpm xterm build first. Use no arguments for throughput, 'memory' for 200 sessions or 'links' for fullscreen redraws.
// pnpm exec bun build --compile --aot --conditions=orca-source --define __ORCA_BUN_AOT__=true tests/tools/benchmarks/terminal-aot-bench.ts --outfile /tmp/terminal-bench
import { HeadlessEmulator } from '../../../src/main/daemon/emulation/headless-emulator'

declare const __ORCA_BUN_AOT__: boolean
declare const Bun: {
  gc(force: boolean): void
  hash(input: string): bigint
}

if (typeof __ORCA_BUN_AOT__ !== 'boolean' || !__ORCA_BUN_AOT__) {
  throw new Error('Build with the daemon AOT settings listed above')
}

const options = { cols: 100, rows: 28, scrollback: 5000 }
const batchRows = 200
const logs = Array.from(
  { length: batchRows },
  (_, i) =>
    `\x1b[3${(i % 6) + 1}m${i % 9 ? 'PASS' : 'WARN'}\x1b[0m src/main/task-${i}.ts \x1b[36m${i * 7}\x1b[0m ms\r\n`
).join('')
const fixtures = {
  logs,
  linked: `${logs}\x1b]8;;https://example.org\x07docs\x1b]8;;\x07\r\n`,
  plain: '2026-12-25T10:05:00Z GET /api/v1/users 200 resolved in 31ms index.ts\r\n',
  styled: '\x1b[32mPASS\x1b[0m src/main/index.ts \x1b[36m200\x1b[0m resolved in 31ms\r\n',
  unicode: 'src/main/index.ts 日本語テキスト 한국어 émoji 🚀🎉 ├──┤\r\n',
  tui: `\x1b[?2026h\x1b[H${Array.from(
    { length: options.rows },
    (_, i) => `\x1b[${i + 1};1H${'\x1b[38;5;123;48;5;235m12345'.repeat(20)}`
  ).join('')}\x1b[0m\x1b[?2026l`
}

function replay(term: HeadlessEmulator, text: string) {
  for (let i = 0; i < text.length; i += 65536) {
    if (!term.writeSync(text.slice(i, i + 65536))) {
      throw new Error('sync write unavailable')
    }
  }
}

function measure(fn: () => void) {
  const start = performance.now()
  fn()
  return performance.now() - start
}

function rss() {
  Bun.gc(true)
  return Math.round(process.memoryUsage().rss / 1024 / 1024)
}

if (process.argv[2] === 'links') {
  const term = new HeadlessEmulator(options)
  replay(term, 'normal screen\x1b[?1049h')
  const frames = ['left', 'right'].map((side) => {
    const link = `\x1b]8;;https://example.org/${side}\x07A\x1b]8;;\x07`
    return `\x1b[?2026h\x1b[15;70H${link.repeat(20)}\x1b[?2026l`
  })
  const redrawMs = measure(() => {
    for (let i = 0; i < 5000; i++) {
      replay(term, frames[i % 2])
    }
  })
  const snapshot = term.getSnapshot()
  if (snapshot.oscLinks?.length !== 20) {
    throw new Error('Incomplete fullscreen links')
  }
  const redrawMiB = rss()
  replay(term, '\x1b[?1049l')
  if (!term.getSnapshot().snapshotAnsi.includes('normal screen')) {
    throw new Error('Missing normal screen')
  }
  const hash = Bun.hash(snapshot.snapshotAnsi).toString(16)
  console.log(JSON.stringify({ name: 'links', redrawMiB, redrawMs, hash }))
  term.dispose()
} else if (process.argv[2] === 'memory') {
  const terms = Array.from({ length: 200 }, () => new HeadlessEmulator(options))
  const idleMiB = rss()
  const frame = fixtures.tui.repeat(10)
  for (const term of terms) {
    if (!term.writeSync(frame)) {
      throw new Error('sync write unavailable')
    }
  }
  const redrawMiB = rss()
  const history = logs.repeat(Math.ceil((options.scrollback + options.rows) / batchRows))
  const fillMs = measure(() => {
    for (const term of terms) {
      replay(term, history)
    }
  })
  const historyMiB = rss()
  const sessions = terms.filter(
    (term) => term.getSnapshot({ scrollbackRows: 0 }).scrollbackLines === options.scrollback
  ).length
  if (sessions !== terms.length) {
    throw new Error('Incomplete session history')
  }
  console.log(JSON.stringify({ idleMiB, redrawMiB, historyMiB, fillMs, sessions }))
  for (const term of terms) {
    term.dispose()
  }
} else {
  for (const [name, line] of Object.entries(fixtures)) {
    const text = line.repeat(Math.ceil((4 * 1024 * 1024) / Buffer.byteLength(line)))
    const term = new HeadlessEmulator(options)
    replay(term, line.repeat(Math.ceil(65536 / line.length)))
    const parse = measure(() => replay(term, text))
    let ansi = ''
    const snapshot = measure(() => {
      ansi = term.getSnapshot().snapshotAnsi
    })
    const restored = new HeadlessEmulator(options)
    const restore = measure(() => replay(restored, ansi))
    if (restored.getSnapshot().snapshotAnsi !== ansi) {
      throw new Error(`Replay mismatch for ${name}`)
    }
    const mibPerSec = Buffer.byteLength(text) / (1024 * 1024) / (parse / 1000)
    console.log(
      JSON.stringify({
        name,
        mibPerSec,
        snapshotMs: snapshot,
        restoreMs: restore,
        hash: Bun.hash(ansi).toString(16)
      })
    )
    term.dispose()
    restored.dispose()
  }
}
