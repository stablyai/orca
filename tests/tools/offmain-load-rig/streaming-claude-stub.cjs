// A stream-json Claude stand-in whose prompt "storm:<seconds>" streams text deltas and tool calls for that long.
// Other prompts answer at once, so restarts and probes behave like the repo's short stub.
const { randomUUID } = require('node:crypto')

const args = process.argv.slice(2)
if (args.includes('--version') || args.includes('-v')) {
  process.stdout.write('2.1.280 (Claude Code)\n')
  process.exit(0)
}
const argValue = (name) => {
  const joined = args.find((arg) => arg.startsWith(`${name}=`))
  if (joined) {
    return joined.slice(name.length + 1)
  }
  const index = args.indexOf(name)
  return index !== -1 ? args[index + 1] : undefined
}
const sessionId = argValue('--session-id') ?? argValue('--resume') ?? randomUUID()
const write = (frame) => process.stdout.write(`${JSON.stringify(frame)}\n`)
const DELTAS_PER_SECOND = Number(process.env.ORCA_OFFMAIN_RIG_CHAT_DELTAS ?? 20)
const words =
  'the runtime parses output then forwards it to the window while chats stream deltas into the journal'.split(
    ' '
  )
let turn = null

function streamEvent(event) {
  write({
    type: 'stream_event',
    uuid: randomUUID(),
    session_id: sessionId,
    parent_tool_use_id: null,
    event
  })
}

function finishTurn(subtype) {
  if (!turn) {
    return
  }
  clearInterval(turn.timer)
  turn = null
  write({
    type: 'result',
    subtype,
    uuid: randomUUID(),
    session_id: sessionId,
    is_error: subtype !== 'success',
    terminal_reason: 'completed',
    result: 'done'
  })
}

function startMessage() {
  const messageId = `msg_${randomUUID()}`
  turn.message = { id: messageId, text: '', deltas: 0 }
  streamEvent({
    type: 'message_start',
    message: { id: messageId, role: 'assistant', model: 'claude-fake', content: [] }
  })
  streamEvent({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })
}

function endMessage() {
  const { id, text } = turn.message
  streamEvent({ type: 'content_block_stop', index: 0 })
  streamEvent({ type: 'message_stop' })
  write({
    type: 'assistant',
    uuid: randomUUID(),
    session_id: sessionId,
    parent_tool_use_id: null,
    message: { id, role: 'assistant', model: 'claude-fake', content: [{ type: 'text', text }] }
  })
  // A tool call and its result between messages, as an agent's Bash tool would make.
  const toolId = `toolu_${randomUUID().replaceAll('-', '').slice(0, 20)}`
  write({
    type: 'assistant',
    uuid: randomUUID(),
    session_id: sessionId,
    parent_tool_use_id: null,
    message: {
      id: `msg_${randomUUID()}`,
      role: 'assistant',
      model: 'claude-fake',
      content: [{ type: 'tool_use', id: toolId, name: 'Bash', input: { command: 'ls src' } }]
    }
  })
  write({
    type: 'user',
    uuid: randomUUID(),
    session_id: sessionId,
    parent_tool_use_id: null,
    message: {
      role: 'user',
      content: [
        { type: 'tool_result', tool_use_id: toolId, content: 'a.ts\nb.ts\nc.ts\n'.repeat(20) }
      ]
    }
  })
  turn.message = null
}

function startTurn(frame) {
  write({ ...frame, isReplay: true })
  const text = JSON.stringify(frame.message ?? '')
  const match = /storm:(\d+)/.exec(text)
  turn = { endAt: Date.now() + (match ? Number(match[1]) * 1000 : 300), message: null, n: 0 }
  turn.timer = setInterval(() => {
    if (Date.now() >= turn.endAt) {
      if (turn.message) {
        endMessage()
      }
      finishTurn('success')
      return
    }
    if (!turn.message) {
      startMessage()
    }
    turn.n += 1
    const delta = `${words[turn.n % words.length]} ${words[(turn.n * 3) % words.length]} `
    turn.message.text += delta
    turn.message.deltas += 1
    streamEvent({
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'text_delta', text: delta }
    })
    if (turn.message.deltas >= DELTAS_PER_SECOND * 4) {
      endMessage()
    }
  }, 1000 / DELTAS_PER_SECOND)
}

const initializeResponse = {
  commands: [],
  models: [{ value: 'default', displayName: 'Default', description: '' }],
  account: {},
  output_style: 'default',
  available_output_styles: ['default']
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
    let frame = null
    try {
      frame = line ? JSON.parse(line) : null
    } catch {}
    if (frame?.type === 'user') {
      finishTurn('error_during_execution')
      startTurn(frame)
      continue
    }
    if (frame?.type !== 'control_request') {
      continue
    }
    const subtype = frame.request?.subtype
    if (subtype === 'interrupt') {
      finishTurn('error_during_execution')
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
