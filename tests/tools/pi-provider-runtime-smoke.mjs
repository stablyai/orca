import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, mkdir, writeFile, rm, symlink } from 'node:fs/promises'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'
import { runProcess } from '@orca/process-host'
const piCli = process.argv[2] && resolve(process.argv[2])
assert.ok(piCli, 'Pass the installed Pi CLI entrypoint')
const scratch = await mkdtemp(join(tmpdir(), 'orca-pi-provider-'))
const requests = []
const server = createServer(async (req, res) => {
  let body = ''
  for await (const part of req) {
    body += part
  }
  requests.push(JSON.parse(body))
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  for (const chunk of [
    {
      id: 'proof',
      object: 'chat.completion.chunk',
      choices: [
        {
          index: 0,
          delta: { role: 'assistant', content: 'fixture-generated-commit' },
          finish_reason: null
        }
      ]
    },
    {
      id: 'proof',
      object: 'chat.completion.chunk',
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }
    }
  ]) {
    res.write(`data: ${JSON.stringify(chunk)}\n\n`)
  }
  res.end('data: [DONE]\n\n')
})
try {
  const bundleDir = join(scratch, 'bundle')
  await mkdir(bundleDir)
  // The bundle keeps packages external, so it must resolve them from the repo's node_modules.
  await symlink(resolve('node_modules'), join(bundleDir, 'node_modules'), 'junction')
  const bundle = join(bundleDir, 'orca.cjs')
  await build({
    stdin: {
      contents:
        "export {planCommitMessageGeneration} from './src/shared/source-control/ai/generation/commit-message-plan';",
      resolveDir: process.cwd()
    },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: bundle,
    packages: 'external'
  })
  const { planCommitMessageGeneration } = createRequire(import.meta.url)(bundle)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const dir = join(scratch, 'agent')
  await mkdir(join(dir, 'extensions'), { recursive: true })
  await writeFile(
    join(dir, 'extensions', 'provider.ts'),
    `export default function(pi){pi.registerProvider('orca-proof',{name:'Proof',baseUrl:'http://127.0.0.1:${server.address().port}/v1',apiKey:'fixture-only',api:'openai-completions',models:[{id:'local',name:'Proof',reasoning:false,input:['text'],cost:{input:0,output:0,cacheRead:0,cacheWrite:0},contextWindow:8192,maxTokens:256}]})}`
  )
  await writeFile(
    join(dir, 'settings.json'),
    JSON.stringify({ defaultProvider: 'orca-proof', defaultModel: 'local' })
  )
  const planned = planCommitMessageGeneration(
    { agentId: 'pi', model: 'orca-proof/local' },
    'Generate one short commit message.'
  )
  assert.equal(planned.ok, true)
  const fixedArgs = planned.plan.args
  assert.ok(!fixedArgs.includes('--no-extensions'))
  const variants = [
    ['baseline', [...fixedArgs, '--no-extensions']],
    ['extensions-enabled', fixedArgs]
  ]
  const results = []
  for (const [variant, args] of variants) {
    const n = requests.length
    const result = await runProcess({
      program: process.execPath,
      args: [piCli, ...args],
      cwd: scratch,
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        WINDIR: process.env.WINDIR,
        HOME: scratch,
        USERPROFILE: scratch,
        ORCA_BACKGROUND_LAUNCH: '1',
        PI_CODING_AGENT_DIR: dir
      },
      input: planned.plan.stdinPayload,
      timeoutMs: 20000
    })
    results.push({
      variant,
      args,
      code: result.code,
      stdout: result.stdout,
      stderr: result.stderr,
      requests: requests.length - n
    })
  }
  assert.equal(results[0].requests, 0)
  assert.notEqual(results[0].code, 0)
  assert.equal(results[1].code, 0, results[1].stderr)
  assert.match(results[1].stdout, /fixture-generated-commit/)
  assert.equal(results[1].requests, 1)
  // Require Pi catch-up stable ids: since returns entries after that id or refuses an unknown id.
  const sessionFile = join(scratch, 'catch-up.jsonl')
  const rpc = spawn(process.execPath, [piCli, '--mode', 'rpc', '--session', sessionFile], {
    cwd: scratch,
    env: {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      WINDIR: process.env.WINDIR,
      HOME: scratch,
      USERPROFILE: scratch,
      ORCA_BACKGROUND_LAUNCH: '1',
      PI_CODING_AGENT_DIR: dir
    },
    stdio: ['pipe', 'pipe', 'inherit']
  })
  const replies = new Map()
  let settled
  const settledOnce = new Promise((resolve) => (settled = resolve))
  let fail
  const failed = new Promise((_, reject) => (fail = reject))
  const deadline = setTimeout(
    () => fail(new Error('Pi RPC smoke timed out after 30 seconds')),
    30000
  )
  rpc.on('error', fail)
  rpc.on('close', (code, signal) =>
    fail(new Error(`Pi RPC closed (code ${code}, signal ${signal})`))
  )
  rpc.stdin.on('error', fail)
  rpc.stdout.on('error', fail)
  const lines = createInterface({ input: rpc.stdout })
  lines.on('line', (line) => {
    try {
      const record = JSON.parse(line)
      if (record.type === 'response' && replies.has(record.id)) {
        const reply = replies.get(record.id)
        replies.delete(record.id)
        reply(record, line)
      } else if (record.type === 'agent_settled' || record.type === 'agent_end') {
        settled()
      }
    } catch (error) {
      fail(error)
    }
  })
  let next = 0
  const ask = (type, params = {}, id = `smoke-${++next}`) =>
    new Promise((resolve) => {
      replies.set(id, (record, line) => {
        if (id === 'orca-optional-1') {
          assert.ok(line.startsWith('{"id":"orca-optional-1","type":"response",'))
          assert.equal(record.id, id)
        }
        resolve(record)
      })
      rpc.stdin.write(`${JSON.stringify({ ...params, type, id })}\n`)
    })
  try {
    await Promise.race([
      failed,
      (async () => {
        assert.equal((await ask('prompt', { message: 'hello' })).success, true)
        await settledOnce
        const all = await ask('get_entries', {}, 'orca-optional-1')
        assert.equal((await ask('get_state')).success, true)
        assert.equal(all.success, true, all.error)
        const ids = all.data.entries.map((entry) => entry.id)
        assert.ok(ids.length >= 2 && ids.every((id) => typeof id === 'string' && id.length > 0))
        assert.equal(all.data.leafId, ids.at(-1))
        const since = await ask('get_entries', { since: ids[0] })
        assert.deepEqual(
          since.data.entries.map((entry) => entry.id),
          ids.slice(1)
        )
        const unknown = await ask('get_entries', { since: 'not-an-entry' })
        assert.equal(unknown.success, false)
        assert.match(unknown.error, /Entry not found/)
        results.push({ variant: 'rpc-get-entries', entries: ids.length })
      })()
    ])
  } finally {
    clearTimeout(deadline)
    lines.close()
    // Windows cannot delete the scratch directory while the child still uses it as cwd.
    if (rpc.exitCode === null && rpc.signalCode === null) {
      const exited = once(rpc, 'exit')
      rpc.kill()
      await exited
    }
  }
  console.log(
    JSON.stringify(
      {
        scope:
          'Actual Pi CLI and production command planner; isolated extension provider with local OpenAI-compatible fixture.',
        platform: process.platform,
        results
      },
      null,
      2
    )
  )
} finally {
  server.closeAllConnections()
  server.close()
  await rm(scratch, { recursive: true, force: true })
}
