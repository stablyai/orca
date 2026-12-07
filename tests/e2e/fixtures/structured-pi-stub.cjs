// Minimal Pi RPC stub for restart keep-alive E2E: streams text, starts an edit tool, and holds a confirm dialog across restart.
const fs = require('node:fs')
const path = require('node:path')
const readline = require('node:readline')

const [logFile, sessionDir, ...args] = process.argv.slice(2)
const append = (entry) =>
  fs.appendFileSync(logFile, `${JSON.stringify({ pid: process.pid, ...entry })}\n`)

if (args.includes('--version') || args.includes('-v')) {
  process.stdout.write('1.8.0\n')
  process.exit(0)
}

const idx = args.indexOf('--session')
const sessionFile =
  idx !== -1 && args[idx + 1] ? args[idx + 1] : path.join(sessionDir, `pi-e2e-${process.pid}.jsonl`)
fs.mkdirSync(path.dirname(sessionFile), { recursive: true })
if (!fs.existsSync(sessionFile)) {
  const hdr = { type: 'session', version: 3, id: `pi-${process.pid}`, cwd: process.cwd() }
  fs.writeFileSync(sessionFile, `${JSON.stringify(hdr)}\n`)
}

if (!args.includes('--no-session')) {
  append({ event: 'start', args, sessionFile })
}
const write = (frame) => process.stdout.write(`${JSON.stringify(frame)}\n`)
const model = { provider: 'openai', id: 'gpt-6', name: 'GPT-6', reasoning: false }
let isStreaming = false
let msgTs = 0
const reply = (req, data) =>
  write({
    ...(req.id ? { id: req.id } : {}),
    type: 'response',
    command: req.type,
    success: true,
    data
  })
const msg = (text) => ({
  role: 'assistant',
  content: text ? [{ type: 'text', text }] : [],
  timestamp: msgTs
})
const update = (assistantMessageEvent, text) =>
  write({ type: 'message_update', assistantMessageEvent, message: msg(text) })

readline.createInterface({ input: process.stdin, crlfDelay: Infinity }).on('line', (line) => {
  if (!line.trim()) {
    return
  }
  let req
  try {
    req = JSON.parse(line)
  } catch {
    return
  }
  if (req.type === 'get_state') {
    reply(req, {
      sessionFile,
      model,
      thinkingLevel: 'medium',
      isStreaming,
      isCompacting: false,
      pendingMessageCount: 0
    })
  } else if (req.type === 'get_available_models') {
    reply(req, { models: [model] })
  } else if (req.type === 'get_commands') {
    reply(req, { commands: [] })
  } else if (req.type === 'get_session_stats') {
    reply(req, { tokens: { input: 10, output: 20, total: 30 } })
  } else if (req.type === 'prompt') {
    append({ event: 'prompt', message: req.message ?? '' })
    isStreaming = true
    msgTs = Date.now()
    reply(req, {})
    const first = 'Before restart text. '
    write({ type: 'agent_start' })
    write({ type: 'message_start', message: msg('') })
    update({ type: 'text_delta', contentIndex: 0, delta: first }, first)
    write({
      type: 'tool_execution_start',
      toolCallId: 'tool-keepalive-1',
      toolName: 'edit',
      args: { path: 'keepalive.txt', oldText: 'old', newText: 'new' }
    })
    write({
      type: 'extension_ui_request',
      id: 'dlg-restart-1',
      method: 'confirm',
      title: 'Apply keepalive edit?',
      message: 'Confirm edit across restart'
    })
  } else if (req.type === 'extension_ui_response') {
    append({ event: 'dialog_response', id: req.id, confirmed: req.confirmed })
    if (!isStreaming || req.id !== 'dlg-restart-1') {
      return
    }
    const full = 'Before restart text. After restart text.'
    write({
      type: 'tool_execution_end',
      toolCallId: 'tool-keepalive-1',
      toolName: 'edit',
      result: { details: { patch: '@@ -1 +1 @@\n-old\n+new' } },
      isError: false
    })
    update({ type: 'text_delta', contentIndex: 0, delta: 'After restart text.' }, full)
    update({ type: 'text_end', contentIndex: 0, content: full }, full)
    write({ type: 'message_end', message: msg(full) })
    isStreaming = false
    write({ type: 'agent_end' })
    write({ type: 'agent_settled' })
  } else {
    reply(req, {})
    if (req.type === 'abort' && isStreaming) {
      isStreaming = false
      write({ type: 'agent_end' })
      write({ type: 'agent_settled' })
    }
  }
})
