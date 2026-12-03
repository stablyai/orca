#!/usr/bin/env node
// A scripted terminal program for Hotel E2E: it reports its own status with the public Program
// Status Protocol (OSC 7501), exactly as a supporting agent CLI does. It is not a real agent.
// Each stdin line is `<state> [kind] [title...]`, e.g. `working Refactor the parser` or
// `blocked permission`; `mail <to> <type> <subject> | <body>` sends orchestration mail as this
// terminal with the Orca CLI, as an agent would (a body `<char>*<n>` is that character n times, and
// inside a body `{<char>*<n>}` is a run of n and `\n` a line break, since a terminal line cannot
// carry a long or multi-line body); `start <server> <worktree> <display name> | <spec>` starts one
// codex worker, kept open, on that paired server with `orca orchestration worker-start --on`;
// `cli <args...>` runs `orca <args...> --json` (e.g. worker-show, worker-release); `quit` exits.
const { spawn } = require('node:child_process')
const { appendFileSync } = require('node:fs')

const app = process.argv[2] || 'hotel-e2e-agent'
// Acknowledgements also go to this file, so a test can read them while the tab is hidden.
const logPath = process.argv[3]

function say(text) {
  process.stdout.write(`${text}\r\n`)
  if (logPath) {
    appendFileSync(logPath, `${text}\n`)
  }
}

function b64(text) {
  return Buffer.from(text, 'utf8').toString('base64')
}

function oneLine(text) {
  return text.replace(/\s+/g, ' ').slice(0, 300)
}

/** Run the profile's own `orca` CLI as this terminal, as an agent would. */
function runOrca(args, onExit) {
  const child = spawn('orca', [...args, '--json'], { stdio: ['ignore', 'pipe', 'pipe'] })
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', (data) => {
    stdout += String(data)
  })
  child.stderr.on('data', (data) => {
    stderr += String(data)
  })
  child.on('error', (error) => onExit('spawn-error', stdout, error.message))
  child.on('exit', (code) => onExit(code, stdout, stderr))
}

function report(line) {
  const [state, ...rest] = line.trim().split(/\s+/)
  if (!state) {
    return
  }
  if (state === 'mail') {
    const [to, type, ...words] = rest
    const [subject, written = ''] = words.join(' ').split(' | ')
    const repeat = /^(.)\*(\d+)$/.exec(written)
    const body = repeat
      ? repeat[1].repeat(Number(repeat[2]))
      : written
          .replace(/\{(.)\*(\d+)\}/g, (_, char, count) => char.repeat(Number(count)))
          .replace(/\\n/g, '\n')
    runOrca(
      ['orchestration', 'send', '--to', to, '--type', type, '--subject', subject, '--body', body],
      (code, _stdout, stderr) => say(`HOTEL_PROGRAM_MAILED code=${code} ${oneLine(stderr)}`)
    )
    return
  }
  if (state === 'start') {
    const [server, worktree, ...words] = rest
    const [displayName, spec = ''] = words.join(' ').split(' | ')
    runOrca(
      [
        'orchestration',
        'worker-start',
        '--spec',
        spec,
        '--on',
        server,
        '--worktree',
        worktree,
        '--agent',
        'codex',
        '--keep-open',
        '--display-name',
        displayName
      ],
      (code, stdout, stderr) => {
        const dispatch = /"dispatchId"\s*:\s*"([^"]+)"/.exec(stdout)?.[1] ?? ''
        const task = /"taskId"\s*:\s*"([^"]+)"/.exec(stdout)?.[1] ?? ''
        say(`HOTEL_PROGRAM_START_RECEIPT ${stdout.replace(/\s+/g, ' ').slice(0, 1500)}`)
        say(
          `HOTEL_PROGRAM_STARTED code=${code} dispatch=${dispatch} task=${task} ${oneLine(stderr)}`
        )
      }
    )
    return
  }
  if (state === 'cli') {
    runOrca(rest, (code, stdout, stderr) =>
      say(
        `HOTEL_PROGRAM_CLI code=${code} ${oneLine(stderr)} ${stdout.replace(/\s+/g, ' ').slice(0, 1500)}`
      )
    )
    return
  }
  if (state === 'quit') {
    say('HOTEL_PROGRAM_EXITED')
    process.exit(0)
    return
  }
  const fields = [`state=${state}`, `app=${app}`]
  let words = rest
  if (state === 'blocked' && ['permission', 'question', 'auth'].includes(rest[0])) {
    fields.push(`kind=${rest[0]}`)
    words = rest.slice(1)
  }
  if (words.length > 0) {
    fields.push(`title=${b64(words.join(' '))}`)
  }
  process.stdout.write(`\x1b]7501;${fields.join(':')}\x07`)
  say(`HOTEL_PROGRAM_REPORTED ${state}`)
}

say(`HOTEL_PROGRAM_READY handle=${process.env.ORCA_TERMINAL_HANDLE || ''} pid=${process.pid}`)
let pending = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  pending += String(chunk)
  let index = pending.search(/[\r\n]/)
  while (index !== -1) {
    const line = pending.slice(0, index)
    pending = pending.slice(index + 1)
    report(line)
    index = pending.search(/[\r\n]/)
  }
})
