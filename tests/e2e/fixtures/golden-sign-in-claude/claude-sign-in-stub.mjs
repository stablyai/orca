import { existsSync, renameSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

// Cross-platform fake `claude` CLI for golden E2E sign-in recovery.
// - When signed in (authMarkerFile exists): replies to Turn 1 with a 45-line message (creating a
//   genuinely scrollable transcript) and exits cleanly after the turn so a subsequent prompt
//   re-acquires the CLI; replies to later prompts with `GOLDEN_SIGN_IN_REPLY: <prompt>`.
// - When signed out (authMarkerFile absent): `initialize` reports `tokenSource: 'none'` so Orca's
//   real `claudeInitializationAuthError` refuses acquisition as `notSignedIn`, returning the queued
//   user submission with `returnedRejection: { kind: 'notSignedIn' }`.
const authFile = process.env.ORCA_E2E_SIGN_IN_AUTH_FILE ?? ''
const exitFile = process.env.ORCA_E2E_SIGN_IN_EXIT_FILE ?? ''
const isSignedIn = () => Boolean(authFile && existsSync(authFile))

if (process.argv.includes('--version')) {
  process.stdout.write('2.1.258 (Claude Code)\n')
  process.exit(0)
}

if (process.argv.includes('auth') && process.argv.includes('login')) {
  if (authFile) {
    writeFileSync(authFile, 'signed-in\n', 'utf8')
  }
  process.stdout.write('GOLDEN_CLAUDE_LOGIN_DONE\n')
  process.exit(0)
}

function readFlag(name) {
  for (let i = 0; i < process.argv.length; i += 1) {
    const arg = process.argv[i]
    if (arg === name && i + 1 < process.argv.length) {
      return process.argv[i + 1]
    }
    if (arg.startsWith(`${name}=`)) {
      return arg.slice(name.length + 1)
    }
  }
  return null
}

const sessionId =
  readFlag('--session-id') ?? readFlag('--resume') ?? 'golden-sign-in-claude-session'
const emit = (frame) => process.stdout.write(`${JSON.stringify(frame)}\n`)

let initEmitted = false
let replySeq = 0

function extractUserText(frame) {
  const content = frame?.message?.content
  if (typeof content === 'string') {
    return content
  }
  if (Array.isArray(content)) {
    return content
      .map((part) =>
        part && typeof part === 'object' && typeof part.text === 'string' ? part.text : ''
      )
      .join('')
  }
  return ''
}

createInterface({ input: process.stdin }).on('line', (line) => {
  let frame
  try {
    frame = JSON.parse(line)
  } catch {
    return
  }

  if (frame.type === 'control_request') {
    const subtype = frame.request?.subtype
    if (subtype === 'initialize') {
      const signedIn = isSignedIn()
      emit({
        type: 'control_response',
        response: {
          subtype: 'success',
          request_id: frame.request_id,
          response: {
            commands: [],
            models: [
              {
                value: 'claude-sonnet-4-6',
                displayName: 'Claude Sonnet 4.6',
                description: 'Golden E2E stub model'
              }
            ],
            account: signedIn
              ? { tokenSource: 'oauth', apiKeySource: 'none', email: 'e2e@example.com' }
              : { tokenSource: 'none', apiKeySource: 'none' }
          }
        }
      })
      if (signedIn && !initEmitted) {
        initEmitted = true
        emit({
          type: 'system',
          subtype: 'init',
          session_id: sessionId,
          cwd: process.cwd(),
          model: 'claude-sonnet-4-6',
          tools: [],
          permissionMode: 'default'
        })
      }
      return
    }
    emit({
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: frame.request_id,
        response: {}
      }
    })
    return
  }

  if (frame.type === 'user' && isSignedIn()) {
    replySeq += 1
    const promptText = extractUserText(frame).trim()
    const isSetupTurn = promptText.includes('SETUP_SCROLLABLE_TRANSCRIPT')
    const replyText = isSetupTurn
      ? Array.from(
          { length: 45 },
          (_, i) => `Checklist item ${i + 1}: verifying scrollable transcript for sign-in card.`
        ).join('\n')
      : `GOLDEN_SIGN_IN_REPLY: ${promptText}`
    emit({
      type: 'assistant',
      session_id: sessionId,
      parent_tool_use_id: null,
      uuid: `golden-assistant-${replySeq}`,
      message: {
        id: `msg-golden-${replySeq}`,
        role: 'assistant',
        model: 'claude-sonnet-4-6',
        content: [{ type: 'text', text: replyText }]
      }
    })
    emit({
      type: 'result',
      subtype: 'success',
      session_id: sessionId,
      is_error: false,
      num_turns: 1,
      result: replyText
    })
    if (isSetupTurn) {
      // Flush stdout completely, atomically publish this PID via temp+rename (never half-written),
      // and exit cleanly so the test observes real OS process teardown before Turn 2.
      process.stdout.write('', () => {
        if (exitFile) {
          const tmpFile = `${exitFile}.${process.pid}.tmp`
          writeFileSync(tmpFile, `${process.pid}\n`, 'utf8')
          renameSync(tmpFile, exitFile)
        }
        process.exit(0)
      })
    }
  }
})

process.stdin.on('end', () => process.exit(0))
setTimeout(() => process.exit(3), 120_000).unref()
