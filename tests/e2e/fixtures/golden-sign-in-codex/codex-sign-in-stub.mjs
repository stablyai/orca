import { existsSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

// Cross-platform fake `codex` CLI for golden E2E sign-in recovery.
// Emits real Codex app-server `requiresOpenaiAuth: true` and `codexErrorInfo: 'unauthorized'`
// until `codex login` writes the per-test auth marker file, then completes turns normally.
const authFile = process.env.ORCA_E2E_SIGN_IN_AUTH_FILE ?? ''
const isSignedIn = () => Boolean(authFile && existsSync(authFile))

if (process.argv.includes('--version')) {
  process.stdout.write('codex-cli 0.158.0\n')
  process.exit(0)
}

if (process.argv.includes('login')) {
  if (authFile) {
    writeFileSync(authFile, 'signed-in\n', 'utf8')
  }
  process.stdout.write('GOLDEN_CODEX_LOGIN_DONE\n')
  process.exit(0)
}

if (!process.argv.includes('app-server')) {
  process.stderr.write(`unsupported args: ${process.argv.slice(2).join(' ')}\n`)
  process.exit(2)
}

const threadId = 'golden-sign-in-codex-thread'
let turnSeq = 0

const send = (frame) => process.stdout.write(`${JSON.stringify(frame)}\n`)
const notify = (method, params) => send({ method, params: { threadId, ...params } })

function runTurn(clientUserMessageId) {
  turnSeq += 1
  const turnId = `golden-sign-in-turn-${turnSeq}`
  notify('thread/status/changed', { status: { type: 'active' } })
  notify('turn/started', { turn: { id: turnId, status: 'inProgress' } })
  const echo = {
    type: 'userMessage',
    id: `golden-user-${turnSeq}`,
    clientId: clientUserMessageId,
    content: []
  }
  notify('item/started', { turnId, item: echo })
  notify('item/completed', { turnId, item: echo })

  if (!isSignedIn()) {
    notify('thread/status/changed', { status: { type: 'idle' } })
    notify('turn/completed', {
      turn: {
        id: turnId,
        status: 'failed',
        error: {
          codexErrorInfo: 'unauthorized',
          message: 'Authorization: Bearer sk-proj-SECRETTOKEN9876543210\nNot signed in.'
        }
      }
    })
    return
  }

  const replyId = `golden-reply-${turnSeq}`
  const replyText = 'GOLDEN_SIGN_IN_CODEX_REPLY'
  notify('item/started', { turnId, item: { type: 'agentMessage', id: replyId, text: '' } })
  notify('item/agentMessage/delta', { turnId, itemId: replyId, delta: replyText })
  notify('item/completed', { turnId, item: { type: 'agentMessage', id: replyId, text: replyText } })
  notify('thread/status/changed', { status: { type: 'idle' } })
  notify('turn/completed', { turn: { id: turnId, status: 'completed' } })
}

createInterface({ input: process.stdin }).on('line', (line) => {
  let frame
  try {
    frame = JSON.parse(line)
  } catch {
    return
  }
  if (frame.method === undefined || frame.id === undefined) {
    return
  }
  const reply = (result) => send({ id: frame.id, result })
  switch (frame.method) {
    case 'initialize':
    case 'skills/extraRoots/set':
      return reply({})
    case 'config/read':
      return reply({ config: {} })
    case 'skills/list':
      return reply({ data: [] })
    case 'thread/backgroundTerminals/list':
    case 'thread/turns/list':
      return reply({ data: [], nextCursor: null })
    case 'account/read':
      return reply(
        isSignedIn()
          ? { account: { type: 'chatgpt', email: 'e2e@example.com' }, requiresOpenaiAuth: false }
          : { account: null, requiresOpenaiAuth: true }
      )
    case 'model/list':
      return reply({
        data: [
          {
            model: 'golden-sign-in-model',
            displayName: 'Golden Sign-In Model',
            isDefault: true,
            supportedReasoningEfforts: []
          }
        ],
        nextCursor: null
      })
    case 'thread/start':
    case 'thread/resume':
      return reply({ thread: { id: threadId }, model: 'golden-sign-in-model' })
    case 'turn/start':
      reply({ turn: { id: `golden-sign-in-turn-${turnSeq + 1}`, status: 'inProgress' } })
      return runTurn(frame.params?.clientUserMessageId)
    case 'turn/interrupt':
      reply({})
      notify('thread/status/changed', { status: { type: 'idle' } })
      return notify('turn/completed', {
        turn: { id: `golden-sign-in-turn-${Math.max(1, turnSeq)}`, status: 'interrupted' }
      })
    default:
      send({ id: frame.id, error: { code: -32601, message: 'method not found' } })
  }
})

process.stdin.on('end', () => process.exit(0))
setTimeout(() => process.exit(3), 120_000).unref()
