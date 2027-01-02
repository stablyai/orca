// Stand-in Codex CLI for cross-OS E2E verification; zero network requests.
const { randomUUID } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const readline = require('node:readline')

const [stateDir, ...args] = process.argv.slice(2)
fs.mkdirSync(stateDir, { recursive: true })
fs.appendFileSync(
  path.join(stateDir, 'codex-launches.jsonl'),
  `${JSON.stringify({ pid: process.pid, codexHome: process.env.CODEX_HOME ?? null, args })}\n`
)

if (args.includes('--version') || args.includes('-V')) {
  process.stdout.write('codex-cli 0.115.0\n')
  process.exit(0)
}

const send = (msg) => process.stdout.write(`${JSON.stringify(msg)}\n`)
const threads = new Map()
const threadStorePath = path.join(stateDir, 'codex-threads.json')

function loadStoredThreads() {
  try {
    return JSON.parse(fs.readFileSync(threadStorePath, 'utf8'))
  } catch {
    return {}
  }
}

function saveStoredThread(id, data) {
  const all = loadStoredThreads()
  all[id] = data
  fs.writeFileSync(threadStorePath, JSON.stringify(all, null, 2))
}

function writeRollout(codexHome, threadId, cwd, userText, assistantText) {
  if (!codexHome) {
    return null
  }
  const dir = path.join(codexHome, 'sessions', '2027', '01', '02')
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, `rollout-2027-01-02T00-00-00-${threadId}.jsonl`)
  const lines = [
    {
      type: 'session_meta',
      payload: {
        id: threadId,
        session_id: threadId,
        timestamp: new Date().toISOString(),
        cwd: cwd || process.cwd(),
        originator: 'codex_cli_rs',
        cli_version: '0.115.0',
        history_mode: 'legacy'
      }
    },
    {
      type: 'response_item',
      payload: {
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text: userText }]
      }
    },
    {
      type: 'response_item',
      payload: {
        type: 'message',
        role: 'assistant',
        content: [{ type: 'output_text', text: assistantText }]
      }
    }
  ]
  fs.writeFileSync(file, `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`)
  return file
}

function findRolloutPath(threadId) {
  const stored = loadStoredThreads()[threadId]
  if (stored?.rolloutPath && fs.existsSync(stored.rolloutPath)) {
    return stored.rolloutPath
  }
  return null
}

readline.createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) {
    return
  }
  let msg
  try {
    msg = JSON.parse(line)
  } catch {
    return
  }
  const { id, method, params } = msg
  if (method === 'initialized') {
    return
  }
  if (method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id,
      result: { userAgent: 'codex-stub/0.115.0' }
    })
    return
  }
  if (method === 'account/rateLimits/read') {
    const nowSec = Math.floor(Date.now() / 1000)
    send({
      jsonrpc: '2.0',
      id,
      result: {
        rateLimits: {
          planType: 'plus',
          primary: { usedPercent: 28, windowDurationMins: 300, resetsAt: nowSec + 10_800 },
          secondary: { usedPercent: 45, windowDurationMins: 10_080, resetsAt: nowSec + 345_600 }
        },
        rateLimitResetCredits: { availableCount: 0 }
      }
    })
    return
  }
  if (method === 'model/list') {
    send({
      jsonrpc: '2.0',
      id,
      result: {
        data: [
          {
            id: 'gpt-5-codex',
            displayName: 'GPT-5 Codex',
            isDefault: true,
            supportedReasoningEfforts: [{ reasoningEffort: 'medium', description: 'Medium' }],
            defaultReasoningEffort: 'medium'
          }
        ],
        nextCursor: null
      }
    })
    return
  }
  if (method === 'hooks/list') {
    send({ jsonrpc: '2.0', id, result: { hooks: [] } })
    return
  }
  if (method === 'thread/loaded/list') {
    send({ jsonrpc: '2.0', id, result: { data: [...threads.keys()], nextCursor: null } })
    return
  }
  if (method === 'thread/backgroundTerminals/list') {
    send({ jsonrpc: '2.0', id, result: { data: [], nextCursor: null } })
    return
  }
  if (method === 'thread/start') {
    const threadId = `thr_${randomUUID().replace(/-/g, '').slice(0, 16)}`
    const cwd = params?.cwd || process.cwd()
    const codexHome = process.env.CODEX_HOME || ''
    const rolloutPath = writeRollout(codexHome, threadId, cwd, 'seed', 'ready')
    const state = { id: threadId, cwd, codexHome, rolloutPath, turns: [] }
    threads.set(threadId, state)
    saveStoredThread(threadId, state)
    send({
      jsonrpc: '2.0',
      id,
      result: {
        thread: { id: threadId, path: rolloutPath, turns: [] },
        model: 'gpt-5-codex',
        approvalPolicy: 'on-request'
      }
    })
    send({
      jsonrpc: '2.0',
      method: 'thread/started',
      params: { thread: { id: threadId, path: rolloutPath } }
    })
    return
  }
  if (method === 'thread/resume' || method === 'thread/read') {
    const threadId = params?.threadId
    const rolloutPath = findRolloutPath(threadId)
    if (!rolloutPath) {
      send({
        jsonrpc: '2.0',
        id,
        error: { code: -32000, message: `no rollout found for ${threadId}` }
      })
      return
    }
    const stored = loadStoredThreads()[threadId] || { id: threadId, turns: [] }
    threads.set(threadId, stored)
    send({
      jsonrpc: '2.0',
      id,
      result: {
        thread: { id: threadId, path: rolloutPath, turns: stored.turns || [] },
        model: 'gpt-5-codex',
        approvalPolicy: 'on-request'
      }
    })
    return
  }
  if (method === 'thread/turns/list') {
    const stored = loadStoredThreads()[params?.threadId] || { turns: [] }
    send({ jsonrpc: '2.0', id, result: { data: stored.turns || [], nextCursor: null } })
    return
  }
  if (method === 'turn/start') {
    const threadId = params?.threadId
    const turnId = `turn_${randomUUID().replace(/-/g, '').slice(0, 12)}`
    const inputParts = Array.isArray(params?.input) ? params.input : []
    const userText = inputParts.map((p) => p?.text ?? '').join('\n') || 'hello'
    const replyText = 'Codex stub reply kept after account removal.'
    const stored = threads.get(threadId) || loadStoredThreads()[threadId]
    if (stored) {
      const rolloutPath = writeRollout(
        stored.codexHome || process.env.CODEX_HOME,
        threadId,
        stored.cwd,
        userText,
        replyText
      )
      stored.rolloutPath = rolloutPath || stored.rolloutPath
      const turnRecord = {
        id: turnId,
        status: 'completed',
        items: [
          {
            id: `u_${turnId}`,
            type: 'userMessage',
            content: [{ type: 'text', text: userText }]
          },
          {
            id: `a_${turnId}`,
            type: 'agentMessage',
            text: replyText
          }
        ]
      }
      stored.turns = [...(stored.turns || []), turnRecord]
      threads.set(threadId, stored)
      saveStoredThread(threadId, stored)
    }
    send({
      jsonrpc: '2.0',
      id,
      result: { turn: { id: turnId, status: 'inProgress', items: [] } }
    })
    setTimeout(() => {
      send({
        jsonrpc: '2.0',
        method: 'turn/started',
        params: { threadId, turn: { id: turnId, status: 'inProgress', items: [] } }
      })
      const itemId = `a_${turnId}`
      send({
        jsonrpc: '2.0',
        method: 'item/started',
        params: { threadId, turnId, item: { id: itemId, type: 'agentMessage', text: '' } }
      })
      send({
        jsonrpc: '2.0',
        method: 'item/agentMessage/delta',
        params: { threadId, turnId, itemId, delta: replyText }
      })
      send({
        jsonrpc: '2.0',
        method: 'item/completed',
        params: { threadId, turnId, item: { id: itemId, type: 'agentMessage', text: replyText } }
      })
      send({
        jsonrpc: '2.0',
        method: 'turn/completed',
        params: {
          threadId,
          turn: { id: turnId, status: 'completed', items: [] }
        }
      })
    }, 100)
    return
  }
  if (method === 'turn/interrupt' || method === 'thread/unsubscribe' || method === 'config/batchWrite') {
    send({ jsonrpc: '2.0', id, result: {} })
    return
  }
  if (id !== undefined) {
    send({ jsonrpc: '2.0', id, result: {} })
  }
})
