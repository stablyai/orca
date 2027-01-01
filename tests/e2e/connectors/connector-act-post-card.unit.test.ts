import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { main } from '../../../src/cli/index'
import { RuntimeRpcFailureError } from '../../../src/cli/runtime/connection/types'
import type { StructuredAgentSessionHost } from '../../../src/main/native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../../src/main/native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrcaRuntimeService } from '../../../src/main/runtime/orca-runtime'
import { RpcDispatcher } from '../../../src/main/runtime/rpc/dispatcher'
import { CONNECTOR_ACT_METHOD } from '../../../src/main/runtime/rpc/methods/connectors/connector-act'
import { noClientBrowserPages } from '../../../src/main/runtime/rpc/testing/no-client-browser-pages.test-fixtures'

const { callRuntime } = vi.hoisted(() => ({ callRuntime: vi.fn() }))
vi.mock('../../../src/cli/runtime/client', () => ({
  RuntimeClient: class {
    call = callRuntime
  }
}))
vi.mock(
  '../../../src/main/runtime/rpc/methods/orchestration/messaging/bot-request-outcome',
  () => ({
    noteBotRequestPost: async () => {}
  })
)

const SESSION = '55555555-5555-4555-8555-555555555555'
const CARD_FILE = 'deploy card.json'
const CARD = { title: 'Deploy #42', blocks: [{ type: 'text', text: 'Checks passed.' }] }

afterEach(() => {
  setStructuredAgentSessionHost(null)
  callRuntime.mockReset()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

async function fixture(hello: () => string[] = () => ['actions', 'post.card']) {
  const cwd = await mkdtemp(join(tmpdir(), 'slack-post-card-'))
  onTestFinished(() => rm(cwd, { recursive: true, force: true }))
  await writeFile(join(cwd, CARD_FILE), JSON.stringify(CARD))
  vi.stubEnv('ORCA_AGENT_SESSION_ID', SESSION)
  vi.stubEnv('ORCA_AGENT_SESSION_TOOL_TOKEN', undefined)
  vi.stubEnv('ORCA_SHARED_TOOL_PROCESS_PROVIDER', undefined)
  vi.stubEnv('ORCA_TERMINAL_HANDLE', undefined)
  vi.stubEnv('ORCA_CLI_CWD', undefined)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the bot lookup only reads the session's workspace.
  setStructuredAgentSessionHost({
    deps: { store: { getConversation: () => ({ location: { workspaceId: 'folder:bot-home' } }) } }
  } as unknown as StructuredAgentSessionHost)
  const sends: unknown[] = []
  const runtime = {
    parts: {
      bots: {
        lookAround: { botOfTidyUp: () => null, botOfLook: () => null },
        getExternalConversationSeam: () => undefined,
        getConnectorCloud: () => ({
          status: () => 'ok',
          cloudFeatures: () => new Set(hello()),
          call: async (path: string, body: unknown) => {
            sends.push({ path, body })
            return { ok: true, value: { ok: true, result: { queued: true } } }
          }
        }),
        records: {
          enabled: () => true,
          list: () => [{ id: 'bot', folderWorkspaceId: 'bot-home' }],
          departures: { leaving: () => new Set() }
        }
      },
      host: {
        getRuntimeId: () => 'runtime'
      },
      browser: noClientBrowserPages
    }
  }
  const rpc = new RpcDispatcher({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the connector action reads only these runtime seams.
    runtime: runtime as unknown as OrcaRuntimeService,
    methods: [CONNECTOR_ACT_METHOD]
  })
  callRuntime.mockImplementation(async (method: string, params: unknown) => {
    const response = await rpc.dispatch({ id: 'test', authToken: 'test', method, params })
    if (!response.ok) {
      throw new RuntimeRpcFailureError(response)
    }
    return response
  })
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  const run = async (...args: string[]): Promise<unknown> => {
    const exitCode = process.exitCode
    try {
      await main(['slack', 'post', ...args, '--environment', 'local', '--json'], cwd)
      return JSON.parse(log.mock.lastCall![0])
    } finally {
      process.exitCode = exitCode
    }
  }
  return { run, rpc, cwd, sends }
}

it('delivers a card with or without optional text and keeps the text-only wire format', async () => {
  const { run, sends } = await fixture()
  expect(await run('#deploys', '--card-file', CARD_FILE)).toMatchObject({ ok: true })
  expect(
    await run('user:U1', 'For /Users/alex/project/report.md', '--card-file', CARD_FILE)
  ).toMatchObject({ ok: true })
  expect(await run('slack:T1:C1:123.456', 'Thanks')).toMatchObject({ ok: true })
  expect(sends).toEqual([
    {
      path: '/v1/connector/actions',
      body: {
        v: 1,
        botId: 'bot',
        verb: 'post',
        ref: '#deploys',
        turnFor: 'none',
        args: { card: CARD, postId: expect.any(String) }
      }
    },
    {
      path: '/v1/connector/actions',
      body: {
        v: 1,
        botId: 'bot',
        verb: 'post',
        ref: 'user:U1',
        turnFor: 'none',
        args: {
          card: {
            title: 'Deploy #42',
            blocks: [{ type: 'text', text: 'For report.md' }, ...CARD.blocks]
          },
          postId: expect.any(String)
        }
      }
    },
    {
      path: '/v1/connector/actions',
      body: {
        v: 1,
        botId: 'bot',
        verb: 'post',
        ref: 'slack:T1:C1:123.456',
        turnFor: 'none',
        args: { text: 'Thanks', postId: expect.any(String) }
      }
    }
  ])
})

it('reports card validation and scheduling errors without sending anything', async () => {
  const { run, rpc, cwd, sends } = await fixture()
  await writeFile(join(cwd, CARD_FILE), '{\n  "title": }')
  expect(await run('#deploys', '--card-file', CARD_FILE)).toMatchObject({
    ok: false,
    error: {
      code: 'invalid_card',
      data: { issues: [expect.stringContaining('line 2, column 12')] }
    }
  })
  expect(await run('#deploys', '--card-file', CARD_FILE, '--at', '+30m')).toMatchObject({
    ok: false,
    error: { code: 'invalid_argument', message: '--card-file cannot be used with --at.' }
  })
  expect(
    await rpc.dispatch({
      id: 'scheduled-card',
      authToken: 'test',
      method: 'connector.act',
      params: {
        sessionId: SESSION,
        verb: 'post',
        ref: '#deploys',
        args: { card: CARD, postAt: 1_900_000_000 }
      }
    })
  ).toMatchObject({
    ok: false,
    error: { code: 'connector_invalid_request', message: 'Cards cannot be scheduled with --at.' }
  })
  expect(sends).toEqual([])
})

it.each([false, true])(
  'refuses if post.card is absent at send time (initially present: %s)',
  async (initiallyPresent) => {
    let first = true
    const { run, sends } = await fixture(() => {
      const extra = first && initiallyPresent ? ['post.card'] : []
      first = false
      return ['actions', 'reply.card', ...extra]
    })
    expect(await run('#deploys', '--card-file', CARD_FILE)).toMatchObject({
      ok: false,
      error: {
        code: 'cloud_lacks_post_card',
        message:
          "This connector service doesn't support cards on `orca slack post` yet. Nothing was posted."
      }
    })
    expect(sends).toEqual([])
    expect(await run('#deploys', 'Plain text still works')).toMatchObject({ ok: true })
  }
)

it.each([8, 80])(
  'stops oversized card text stdin before consuming all %s chunks',
  async (count) => {
    const { run, sends } = await fixture()
    let read = 0
    function* textChunks() {
      for (let chunk = 0; chunk < count; chunk++) {
        read++
        yield Buffer.alloc(4096, 'a')
      }
    }
    const input = Readable.from(textChunks())
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the CLI only uses the readable stream interface.
    vi.spyOn(process, 'stdin', 'get').mockReturnValue(input as typeof process.stdin)

    expect(await run('#deploys', '--card-file', CARD_FILE, '--text-file', '-')).toMatchObject({
      ok: false,
      error: { code: 'invalid_card', data: { issues: ['--text-file: input exceeds 12003 bytes'] } }
    })
    expect(read).toBeLessThanOrEqual(4)
    expect(input.destroyed).toBe(true)
    expect(sends).toEqual([])
  }
)

it('bounds the text file while accepting a maximum-length UTF-8 block with a BOM', async () => {
  const { run, cwd, sends } = await fixture()
  const textFile = 'deploy intro.txt'
  const text = '🦦'.repeat(3000)
  await writeFile(join(cwd, textFile), `\uFEFF${text}a`)
  expect(await run('#deploys', '--card-file', CARD_FILE, '--text-file', textFile)).toMatchObject({
    ok: false,
    error: { code: 'invalid_card', data: { issues: ['--text-file: file exceeds 12003 bytes'] } }
  })
  expect(sends).toEqual([])

  await writeFile(join(cwd, textFile), `\uFEFF${text}`)
  expect(await run('#deploys', '--card-file', CARD_FILE, '--text-file', textFile)).toMatchObject({
    ok: true
  })
  expect(sends).toMatchObject([
    { body: { args: { card: { blocks: [{ type: 'text', text }, ...CARD.blocks] } } } }
  ])
})
