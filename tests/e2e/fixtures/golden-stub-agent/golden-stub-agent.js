#!/usr/bin/env node

const READY_MARKER = 'GOLDEN_STUB_AGENT_READY'
const EXIT_MARKER = 'GOLDEN_STUB_AGENT_EXITED'

// The interactive fixture does not implement Codex's JSONL app-server API.
if (process.argv[2] === 'app-server') {
  process.stderr.write("error: unrecognized subcommand 'app-server'\n")
  process.exit(2)
}

const ESC = '\x1b'
const keyboardProtocolMode = process.argv.includes('--keyboard-protocol')
const keyboardProtocolAgent = process.argv.includes('--grok') ? 'Grok' : 'Codex'
// The runtime pastes a launch prompt only to a composer it has seen come up, which it reads from
// bracketed paste and the agent's own glyph. Both are drawn here as Codex draws them.
const launchComposer = process.argv.includes('--launch-composer')
// Match CSI/SS3 tails after ESC; handle Shift+Enter first.
const INCOMPLETE_ESCAPE_TAIL_RE = /^(?:\[[0-9;?]*|O)?$/
const ESCAPE_TAIL_RE = /^(?:\[[0-9;?]*[ -/]*[@-~]|O[@-~])/

let composer = ''
let lastSubmission = ''
let pendingInput = ''
let exiting = false

function render() {
  const lines = composer.split('\n')
  const prompt = launchComposer ? '›' : '>'
  const renderedComposer = lines.map((line, index) => `${index === 0 ? `${prompt} ` : '  '}${line}`)
  process.stdout.write(
    `${keyboardProtocolMode ? `\x1b]0;\u280b ${keyboardProtocolAgent} is thinking\x07\x1b[>1u` : '\x1b]0;Golden Stub Agent\x07'}${[
      '\x1b[H\x1b[2JGolden Stub Agent',
      `[${READY_MARKER}]`,
      '',
      ...renderedComposer,
      '',
      'Shift+Enter inserts a newline. Type exit then Enter to quit.',
      ...(lastSubmission ? [`[GOLDEN_STUB_AGENT_SUBMITTED] ${lastSubmission}`] : [])
    ].join('\r\n')}`
  )
}

function exitCleanly() {
  if (exiting) {
    return
  }
  exiting = true
  if (process.stdin.isTTY) {
    process.stdin.setRawMode(false)
  }
  const idleTitle = keyboardProtocolMode ? `\x1b]0;${keyboardProtocolAgent}\x07` : ''
  process.stdout.write(
    `${idleTitle}${launchComposer ? '\x1b[?2004l' : ''}\x1b[?1049l[${EXIT_MARKER}]\r\n`,
    () => process.exit(0)
  )
}

function submit() {
  if (composer.trim() === 'exit') {
    exitCleanly()
    return
  }
  // Codex is sent a second Enter when a pasted prompt has not started a turn after 1.2 s. An empty
  // composer has nothing to submit, so that Enter leaves the last submission on screen.
  if (composer === '') {
    return
  }
  lastSubmission = composer
  composer = ''
  render()
}

function consumeInput() {
  while (pendingInput.length > 0 && !exiting) {
    const enter = ['\x1b[13u', '\x1b[13;1u'].find((sequence) => pendingInput.startsWith(sequence))
    if (enter) {
      pendingInput = pendingInput.slice(enter.length)
      submit()
      continue
    }
    const shiftEnter = ['\x1b[13;2u', '\x1b[13;2~', '\x1b\r'].find((sequence) =>
      pendingInput.startsWith(sequence)
    )
    if (shiftEnter) {
      pendingInput = pendingInput.slice(shiftEnter.length)
      composer += '\n'
      render()
      continue
    }
    if (pendingInput.startsWith(ESC)) {
      const tail = pendingInput.slice(ESC.length)
      // Wait for the rest of a sequence that is still arriving.
      if (INCOMPLETE_ESCAPE_TAIL_RE.test(tail)) {
        return
      }
      // Consume unsupported sequences whole or the control filter types their tails into the composer.
      const escape = ESCAPE_TAIL_RE.exec(tail)
      if (escape) {
        pendingInput = pendingInput.slice(ESC.length + escape[0].length)
        continue
      }
    }

    const char = pendingInput[0]
    pendingInput = pendingInput.slice(1)
    if (char === '\r' || char === '\n') {
      submit()
    } else if (char === '\x04' || char === '\x03') {
      // Raw mode delivers Ctrl+C as \x03 instead of raising SIGINT.
      exitCleanly()
    } else if (char === '\x7f' || char === '\b') {
      composer = composer.slice(0, -1)
      render()
    } else if (char >= ' ') {
      composer += char
      render()
    }
  }
}

if (process.stdin.isTTY) {
  process.stdin.setRawMode(true)
}
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  pendingInput += typeof chunk === 'string' ? chunk : chunk.toString()
  consumeInput()
})
process.stdin.resume()

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, exitCleanly)
}

if (process.stdout.isTTY) {
  process.stdout.on('resize', () => {
    if (!exiting) {
      render()
    }
  })
}

process.stdout.write(`\x1b[?1049h${launchComposer ? '\x1b[?2004h' : ''}`)
render()
