// Stand-in Antigravity (agy) CLI for cross-OS E2E verification; zero network requests.
const fs = require('node:fs')
const path = require('node:path')
const readline = require('node:readline')

const [stateDir, ...args] = process.argv.slice(2)
fs.mkdirSync(stateDir, { recursive: true })
fs.appendFileSync(
  path.join(stateDir, 'agy-launches.jsonl'),
  `${JSON.stringify({ pid: process.pid, args, adc: process.env.AGY_ADC_AUTH ?? null })}\n`
)

if (args.includes('--version') || args.includes('-v')) {
  process.stdout.write('1.5.35\n')
  process.exit(0)
}

if (args[0] === 'usage' || args.includes('/usage')) {
  const now = Date.now()
  const envelope = {
    status: 'SUCCESS',
    command: {
      name: 'usage',
      data: {
        groups: [
          {
            name: 'Gemini',
            buckets: [
              {
                id: 'gemini-5h',
                name: '5h',
                window: '5h',
                remaining_fraction: 0.72,
                reset_time: new Date(now + 3 * 3600_000).toISOString()
              },
              {
                id: 'gemini-weekly',
                name: 'Weekly',
                window: 'weekly',
                remaining_fraction: 0.64,
                reset_time: new Date(now + 4 * 86400_000).toISOString()
              }
            ]
          }
        ]
      }
    }
  }
  process.stdout.write(`${JSON.stringify(envelope)}\n`)
  process.exit(0)
}

if (args[0] === 'acp') {
  const send = (msg) => process.stdout.write(`${JSON.stringify(msg)}\n`)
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
    const { id, method } = msg
    if (method === 'initialize') {
      send({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: 1,
          agentInfo: { name: 'Antigravity ACP Server', version: '1.5.35' },
          agentCapabilities: {
            loadSession: true,
            sessionCapabilities: { resume: {}, list: {} },
            _meta: { antigravity: { systemPrompt: { append: true } } }
          }
        }
      })
      return
    }
    if (method === 'session/list') {
      send({ jsonrpc: '2.0', id, result: { sessions: [] } })
      return
    }
    if (id !== undefined) {
      send({ jsonrpc: '2.0', id, result: {} })
    }
  })
  return
}

// Interactive terminal mode (used to keep an active agy process open for account drift verification).
process.stdout.write('AGY_STUB_READY\n')
const hold = setInterval(() => {}, 60_000)
process.stdin.on('end', () => {
  clearInterval(hold)
  process.exit(0)
})
