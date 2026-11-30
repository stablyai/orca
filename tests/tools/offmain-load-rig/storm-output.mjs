// Agent-like terminal output at a fixed byte rate: coloured log lines, spinner redraws and title updates.
// Usage: node storm-output.mjs <bytesPerSecond> [seconds]
const rate = Number(process.argv[2] ?? 24_000)
const seconds = Number(process.argv[3] ?? 3_600)
const TICK_MS = 20
const words =
  'reading file src compile test passed failed edit diff apply tool result token stream agent plan'.split(
    ' '
  )
const spinner = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏']
let line = 0
let owed = 0
const endAt = Date.now() + seconds * 1000

function logLine() {
  line += 1
  const n = 6 + (line % 9)
  const text = Array.from({ length: n }, (_, i) => words[(line * 7 + i * 3) % words.length]).join(
    ' '
  )
  return `\x1b[2m${String(line).padStart(6)}\x1b[0m \x1b[3${1 + (line % 6)}m${text}\x1b[0m ${'·'.repeat(line % 30)}\r\n`
}

const timer = setInterval(() => {
  if (Date.now() > endAt) {
    clearInterval(timer)
    return
  }
  owed += (rate * TICK_MS) / 1000
  let out = ''
  while (out.length < owed) {
    out += line % 40 === 0 ? `\x1b]0;agent ${spinner[line % spinner.length]} step ${line}\x07` : ''
    out +=
      line % 5 === 0 ? `\r\x1b[2K${spinner[line % spinner.length]} working… ${line}\r\n` : logLine()
  }
  owed -= out.length
  process.stdout.write(out)
}, TICK_MS)
