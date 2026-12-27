// Minimal Codex app-server stub: made-up models and one short reply per message, without a real CLI.
const fs = require('node:fs')
const readline = require('node:readline')

const [turnLog, ...args] = process.argv.slice(2)
if (args.includes('--version') || args.includes('-V')) {
  process.stdout.write('codex-cli 0.150.0\n')
  process.exit(0)
}
if (!args.includes('app-server')) {
  process.exit(2)
}

const LEVELS = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent']
const demoModel = (model, levelCount, defaultReasoningEffort) => ({
  id: model,
  model,
  displayName: model,
  description: '',
  hidden: false,
  isDefault: levelCount === 7,
  supportedReasoningEfforts: LEVELS.slice(0, levelCount).map((reasoningEffort) => ({
    reasoningEffort,
    description: ''
  })),
  defaultReasoningEffort,
  serviceTiers: []
})
const models = [
  demoModel('demo-seven', 7, 'medium'),
  demoModel('demo-six', 6, 'low'),
  demoModel('demo-four', 4, 'medium')
]

const write = (frame) => process.stdout.write(`${JSON.stringify(frame)}\n`)
const notify = (method, params) => write({ method, params })
const turns = () =>
  fs.existsSync(turnLog)
    ? fs
        .readFileSync(turnLog, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line))
    : []

function runTurn(id, params) {
  fs.appendFileSync(turnLog, `${JSON.stringify({ ...params, pid: process.pid })}\n`)
  // Counted across processes, so a reply after a restart has its own number.
  const count = turns().length
  const { threadId, clientUserMessageId, input } = params
  const turn = { id: `turn-${count}`, status: 'inProgress', items: [], error: null }
  const item = (value) => notify('item/completed', { threadId, turnId: turn.id, item: value })
  write({ id, result: { turn } })
  notify('turn/started', { threadId, turn })
  const echo = { type: 'userMessage', id: `user-${turn.id}`, clientId: clientUserMessageId }
  item({ ...echo, content: input })
  const text = `Stub reply ${count}.`
  // Long enough for the app to see the turn run, which is when it re-reads the level.
  setTimeout(() => {
    item({ type: 'agentMessage', id: `reply-${turn.id}`, text })
    notify('turn/completed', { threadId, turn: { ...turn, status: 'completed' } })
  }, 1_500)
}

const opened = (threadId, { model, cwd, approvalPolicy, sandbox }) => ({
  thread: { id: threadId, turns: [] },
  model: model ?? 'demo-seven',
  // As if set in the user's own settings, so a message sent without a level shows.
  reasoningEffort: 'xhigh',
  serviceTier: null,
  cwd,
  approvalPolicy,
  sandbox
})

const answers = {
  initialize: () => ({ userAgent: 'codex_cli_rs/0.150.0', platformOs: process.platform }),
  'account/read': () => ({ account: { type: 'apiKey' }, requiresOpenaiAuth: true }),
  'config/read': () => ({ config: {} }),
  'model/list': () => ({ data: models, nextCursor: null }),
  'thread/start': (params) => opened(`thread-${process.pid}`, params),
  'thread/resume': (params) => ({
    ...opened(params.threadId, params),
    model: params.model ?? turns().at(-1)?.collaborationMode.settings.model,
    reasoningEffort: turns().at(-1)?.collaborationMode.settings.reasoning_effort
  })
}

readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line)
  if (id === undefined || method === undefined) {
    return
  }
  if (method === 'turn/start') {
    runTurn(id, params)
  } else if (method.endsWith('/list') && method !== 'model/list') {
    write({ id, result: { data: [], nextCursor: null } })
  } else {
    write({ id, result: answers[method]?.(params ?? {}) ?? {} })
  }
})
process.stdin.on('end', () => process.exit(0))
