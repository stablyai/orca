// Stand-in Claude CLI for cross-OS E2E verification; zero network requests.
const { randomUUID } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')

const [stateDir, ...args] = process.argv.slice(2)
fs.mkdirSync(stateDir, { recursive: true })
const logFile = path.join(stateDir, 'claude-launches.jsonl')
fs.appendFileSync(
  logFile,
  `${JSON.stringify({ pid: process.pid, configDir: process.env.CLAUDE_CONFIG_DIR ?? null, args })}\n`
)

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

function encodeProjectPath(p) {
  const separated = p.replaceAll('\\', '/')
  const trimmed =
    separated === '/' || /^[A-Za-z]:\/$/.test(separated)
      ? separated
      : separated.replace(/\/+$/, '')
  return trimmed.replace(/[^a-zA-Z0-9]/g, '-')
}

// Persist a minimal transcript file in CLAUDE_CONFIG_DIR/projects/<encoded-cwd> so Orca's recovery history check finds it.
function ensureTranscript() {
  const configDir = process.env.CLAUDE_CONFIG_DIR
  if (!configDir) {
    return
  }
  const cwds = new Set([process.cwd()])
  try {
    cwds.add(fs.realpathSync.native(process.cwd()))
  } catch {
    // ignore
  }
  for (const dir of cwds) {
    const projectsDir = path.join(configDir, 'projects', encodeProjectPath(dir))
    try {
      fs.mkdirSync(projectsDir, { recursive: true })
      const transcriptFile = path.join(projectsDir, `${sessionId}.jsonl`)
      if (!fs.existsSync(transcriptFile)) {
        fs.writeFileSync(
          transcriptFile,
          `${JSON.stringify({
            type: 'user',
            sessionId,
            uuid: randomUUID(),
            timestamp: new Date().toISOString(),
            message: { role: 'user', content: [{ type: 'text', text: 'seed' }] }
          })}\n`
        )
      }
    } catch {
      // Ignore errors when testing an unreadable/missing account folder.
    }
  }
}

function promptText(message) {
  const content = message?.content
  if (typeof content === 'string') {
    return content
  }
  return Array.isArray(content) ? content.map((part) => part?.text ?? '').join('\n') : ''
}

function emitHealthyUsage() {
  const nowSec = Math.floor(Date.now() / 1000)
  write({
    type: 'rate_limit_event',
    session_id: sessionId,
    uuid: randomUUID(),
    rate_limit_info: {
      status: 'allowed',
      rateLimitType: 'five_hour',
      utilization: 0.34,
      resetsAt: nowSec + 14_400
    }
  })
  write({
    type: 'rate_limit_event',
    session_id: sessionId,
    uuid: randomUUID(),
    rate_limit_info: {
      status: 'allowed',
      rateLimitType: 'seven_day',
      utilization: 0.42,
      resetsAt: nowSec + 432_000
    }
  })
}

function currentAccountId() {
  const configDir = process.env.CLAUDE_CONFIG_DIR
  if (!configDir) return null
  return path.basename(path.dirname(configDir))
}

function consumeAccountLimitHit(accountId) {
  if (!accountId) return null
  const controlPath = path.join(stateDir, 'claude-limit-control.json')
  if (!fs.existsSync(controlPath)) return null
  try {
    const control = JSON.parse(fs.readFileSync(controlPath, 'utf8'))
    const rule = control?.limitAccounts?.[accountId]
    if (!rule || !(rule.remainingHits > 0)) return null
    rule.remainingHits -= 1
    fs.writeFileSync(controlPath, JSON.stringify(control, null, 2))
    return Number(rule.offsetSec) || 120
  } catch {
    return null
  }
}

function startTurn(frame) {
  ensureTranscript()
  const text = promptText(frame.message)
  const accountId = currentAccountId()
  fs.appendFileSync(
    path.join(stateDir, 'claude-prompts.jsonl'),
    `${JSON.stringify({ sessionId, accountId, configDir: process.env.CLAUDE_CONFIG_DIR ?? null, text })}\n`
  )
  write({ ...frame, isReplay: true })

  const limitOffsetFromControl = consumeAccountLimitHit(accountId)
  const limitMatch = text.match(/emit-limit:(\d+)/)
  const offsetSec = limitOffsetFromControl ?? (limitMatch ? Number(limitMatch[1]) : null)
  if (offsetSec !== null) {
    const resetsAtSec = Math.floor(Date.now() / 1000) + offsetSec
    const limitMsg = `Claude AI usage limit reached|${resetsAtSec}`
    setTimeout(() => {
      write({
        type: 'rate_limit_event',
        session_id: sessionId,
        uuid: randomUUID(),
        rate_limit_info: {
          status: 'rejected',
          rateLimitType: 'five_hour',
          utilization: 1,
          resetsAt: resetsAtSec
        }
      })
      write({
        type: 'assistant',
        uuid: randomUUID(),
        session_id: sessionId,
        parent_tool_use_id: null,
        error: 'rate_limit',
        api_error: 'usage_limit_reached',
        message: {
          id: randomUUID(),
          role: 'assistant',
          model: 'claude-fake',
          content: [{ type: 'text', text: limitMsg }]
        }
      })
      write({
        type: 'result',
        subtype: 'error_during_execution',
        uuid: randomUUID(),
        session_id: sessionId,
        is_error: true,
        terminal_reason: 'api_error',
        result: limitMsg
      })
    }, 150)
    return
  }

  const replyText = /continue/i.test(text) ? 'Continued after reset.' : 'Claude stub reply.'
  setTimeout(() => {
    emitHealthyUsage()
    write({
      type: 'assistant',
      uuid: randomUUID(),
      session_id: sessionId,
      parent_tool_use_id: null,
      message: {
        id: randomUUID(),
        role: 'assistant',
        model: 'claude-fake',
        content: [{ type: 'text', text: replyText }]
      }
    })
    write({
      type: 'result',
      subtype: 'success',
      uuid: randomUUID(),
      session_id: sessionId,
      is_error: false,
      terminal_reason: 'completed',
      result: replyText
    })
  }, 150)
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
    let frame
    try {
      frame = line ? JSON.parse(line) : null
    } catch {
      frame = null
    }
    if (!frame) {
      continue
    }
    if (frame.type === 'user') {
      startTurn(frame)
      continue
    }
    if (frame.type !== 'control_request') {
      continue
    }
    const subtype = frame.request?.subtype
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
      ensureTranscript()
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
      emitHealthyUsage()
    }
  }
})
process.stdin.on('end', () => process.exit(0))
