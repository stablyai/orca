// Model stream-json initialize and short prompt turns without a real Claude CLI; generated wrappers pass the launch log first.
const { execFileSync } = require('node:child_process')
const { randomUUID } = require('node:crypto')
const fs = require('node:fs')

const [launchLog, ...args] = process.argv.slice(2)
fs.appendFileSync(launchLog, `${JSON.stringify({ pid: process.pid, args })}\n`)

if (args.includes('--version') || args.includes('-v')) {
  process.stdout.write('2.1.280 (Claude Code)\n')
  process.exit(0)
}

function argValue(name) {
  const joined = args.find((arg) => arg.startsWith(`${name}=`))
  if (joined) {
    return joined.slice(name.length + 1)
  }
  const index = args.indexOf(name)
  return index !== -1 ? args[index + 1] : undefined
}

const sessionId = argValue('--session-id') ?? argValue('--resume') ?? randomUUID()
const write = (frame) => process.stdout.write(`${JSON.stringify(frame)}\n`)
const initializeResponse = {
  commands: [],
  models: [{ value: 'default', displayName: 'Default', description: '' }],
  account: {},
  output_style: 'default',
  available_output_styles: ['default']
}

// A prompt containing "slow" runs until it is interrupted; one containing "plugin-ui" first gets the
// frames a plugin's `$.ui.status` and `$.ui.toast` calls produce in stream-json mode.
const TURN_MS = 500
const SLOW_TURN_MS = 60_000
let turnTimer = null

function promptText(message) {
  const content = message?.content
  if (typeof content === 'string') {
    return content
  }
  return Array.isArray(content) ? content.map((part) => part?.text ?? '').join('\n') : ''
}

// Each prompt line `run: <command>` runs in sh, the way an agent's Bash tool would; its output is logged.
function runPromptCommands(text) {
  for (const line of text.split('\n')) {
    if (!line.startsWith('run: ')) {
      continue
    }
    let output
    try {
      output = execFileSync('/bin/sh', ['-c', line.slice(5)], {
        encoding: 'utf8',
        env: process.env
      })
    } catch (error) {
      output = `failed: ${String(error.stderr || error.stdout || error.message)}`
    }
    fs.appendFileSync(launchLog, `${JSON.stringify({ ran: line.slice(5), output })}\n`)
  }
}

function startTurn(frame) {
  // What the agent was sent, beside the launch log, so a spec can read its exact input.
  fs.appendFileSync(
    launchLog.replace(/\.jsonl$/, '-inputs.jsonl'),
    `${JSON.stringify(frame.message)}\n`
  )
  // The CLI's --replay-user-messages echo, which opens the turn.
  write({ ...frame, isReplay: true })
  runPromptCommands(promptText(frame.message))
  const prompt = JSON.stringify(frame.message ?? '')
  const slow = prompt.includes('slow')
  const pluginUi = prompt.includes('plugin-ui')
  if (prompt.includes('plugin-focus')) {
    write({
      type: 'system',
      subtype: 'ui_panes',
      session_id: sessionId,
      uuid: randomUUID(),
      panes: [{ id: 'blast-radius', title: 'Blast Radius', plugin: 'blast-radius', rows: 10 }],
      shown_id: 'blast-radius',
      focused_id: null,
      focus_requested_id: 'blast-radius'
    })
    return
  }
  if (prompt.includes('fgstream')) {
    streamTurn()
    return
  }
  turnTimer = setTimeout(
    () => {
      turnTimer = null
      if (pluginUi) {
        const ui = { type: 'system', plugin: 'e2e-board', session_id: sessionId }
        write({
          ...ui,
          subtype: 'ui_status',
          text: 'PR 6 · 진행 13 · 대기 6   /board',
          uuid: randomUUID()
        })
        write({
          ...ui,
          subtype: 'ui_toast',
          text: 'Board synced',
          timeout_ms: 3000,
          uuid: randomUUID()
        })
      }
      write({
        type: 'assistant',
        uuid: randomUUID(),
        session_id: sessionId,
        parent_tool_use_id: null,
        message: {
          id: randomUUID(),
          role: 'assistant',
          model: 'claude-fake',
          content: [{ type: 'text', text: 'Stub reply.' }]
        }
      })
      write({
        type: 'result',
        subtype: 'success',
        uuid: randomUUID(),
        session_id: sessionId,
        is_error: false,
        terminal_reason: 'completed',
        result: 'Stub reply.'
      })
    },
    slow ? SLOW_TURN_MS : TURN_MS
  )
}

// Scratch rig: a long streamed text turn (partial-message deltas ~20/s), like a real agent writing a reply.
function streamTurn() {
  const messageId = randomUUID()
  const ev = (event) =>
    write({ type: 'stream_event', event, session_id: sessionId, parent_tool_use_id: null, uuid: randomUUID() })
  ev({
    type: 'message_start',
    message: { model: 'claude-fake', id: messageId, type: 'message', role: 'assistant', content: [], stop_reason: null, usage: { input_tokens: 2, output_tokens: 1 } }
  })
  ev({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })
  const until = Date.now() + Number(process.env.FG_STREAM_MS ?? 150_000)
  let text = ''
  let n = 0
  const tick = setInterval(() => {
    n += 1
    const delta = `word${n} streamed text chunk. `
    text += delta
    ev({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: delta } })
    if (Date.now() < until) {
      return
    }
    clearInterval(tick)
    turnTimer = null
    ev({ type: 'content_block_stop', index: 0 })
    ev({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: n } })
    ev({ type: 'message_stop' })
    write({
      type: 'assistant',
      uuid: randomUUID(),
      session_id: sessionId,
      parent_tool_use_id: null,
      message: { id: messageId, role: 'assistant', model: 'claude-fake', content: [{ type: 'text', text }] }
    })
    write({ type: 'result', subtype: 'success', uuid: randomUUID(), session_id: sessionId, is_error: false, terminal_reason: 'completed', result: 'done' })
  }, 50)
  turnTimer = { stream: tick }
}

function interruptTurn() {
  if (!turnTimer) {
    return
  }
  if (turnTimer.stream) {
    clearInterval(turnTimer.stream)
  } else {
    clearTimeout(turnTimer)
  }
  turnTimer = null
  write({
    type: 'result',
    subtype: 'error_during_execution',
    is_error: true,
    session_id: sessionId,
    parent_tool_use_id: null
  })
}

let buffer = ''
let initSent = false
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buffer += String(chunk)
  let index
  while ((index = buffer.indexOf('\n')) !== -1) {
    const line = buffer.slice(0, index).trim()
    buffer = buffer.slice(index + 1)
    let frame
    try {
      frame = line ? JSON.parse(line) : null
    } catch {
      frame = null
    }
    fs.appendFileSync(
      `${launchLog}.requests.jsonl`,
      `${JSON.stringify({
        pid: process.pid,
        type: frame?.type ?? null,
        subtype: frame?.request?.subtype ?? null
      })}\n`
    )
    if (frame?.type === 'user') {
      startTurn(frame)
      continue
    }
    if (frame?.type !== 'control_request') {
      continue
    }
    const subtype = frame.request?.subtype
    if (subtype === 'interrupt') {
      interruptTurn()
    }
    write({
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: frame.request_id,
        response: subtype === 'initialize' ? initializeResponse : {}
      }
    })
    if (subtype === 'initialize' && !initSent) {
      initSent = true
      write({
        type: 'system',
        subtype: 'init',
        session_id: sessionId,
        uuid: randomUUID(),
        model: 'claude-fake',
        cwd: process.cwd(),
        tools: [],
        mcp_servers: [],
        permissionMode: 'default',
        slash_commands: [],
        apiKeySource: 'none',
        output_style: 'default'
      })
    }
  }
})
process.stdin.on('end', () => process.exit(0))
