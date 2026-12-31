// Shared API keys end to end, against a local test API: `keys list` shows no value and leaves out a
// `never` key, `http --key` reaches the API with the key attached and scrubs it from the answer, an
// off-list host is refused, a method the key does not allow is refused before anyone is asked, a bot
// allowed without asking is asked again past the key's daily limit, a bot launch gets only the keys
// that allow that bot, `keys run` gives a script a placeholder and a gateway address (never the key)
// through which its request reaches the API with the key, the address stops working once the script
// exits, and the made-up keys show up nowhere: not in CLI output, the script's own environment, the
// app's logs, the sealed record file, or any other file.
import { createServer, request, type Server } from 'node:http'
import path from 'node:path'
import { readFileSync, writeFileSync } from 'node:fs'
import { expect } from '@stablyai/playwright-test'
import type { ApiKeyAddInput } from '../../../src/shared/api-keys/api-keys-types'
import { test } from '../desktop/electron-fixtures/orca-app'
import { waitForActiveWorktree, waitForSessionReady } from '../desktop/renderer-probes/store'
import {
  createAgentCli,
  filesUnder,
  filesWithHits,
  isRecord
} from '../browser/password-agent-login/agent-login-harness'

const LOOPBACK_ENV = 'ORCA_E2E_API_KEYS_LOOPBACK_HTTP'
const APPROVAL_ENV = 'ORCA_E2E_BROWSER_PASSWORD_AGENT_APPROVAL'
const BOTS_ENV = 'ORCA_E2E_BROWSER_PASSWORD_AGENT_BOTS'
// Made-up tokens standing in for the ORCA_BOT_TOOLS_TOKEN two bots' runs would carry.
const ALLOWED_BOT = { token: 'e2e-bot-token-allowed', id: 'e2e-bot-1' }
const OTHER_BOT = { token: 'e2e-bot-token-other', id: 'e2e-bot-2' }

// Made-up key values. Each may sit only in the sealed key file and reach only the test API.
const VALUES = {
  WEATHER_KEY: 'e2e-key-Wq7Lm2-thistle-5531-vv',
  BOT_KEY: 'e2e-key-Rt4Nx8-copper-9902-kk',
  HIDDEN_KEY: 'e2e-key-Hd1Zp6-meadow-3317-qq',
  NOENV_KEY: 'e2e-key-Ne5Bc3-cinder-7746-jj',
  CAP_KEY: 'e2e-key-Cp2Lx9-harbor-6618-mm'
} as const
const VALUE_BY_NAME: Record<string, string> = { ...VALUES }
const countValues = (text: string): number =>
  Object.values(VALUES).reduce((total, value) => total + text.split(value).length - 1, 0)
const placeholderOf = (envName: string) => `orca-placeholder-send-through-${envName}_BASE_URL`
const GATEWAY_URL = /^http:\/\/127\.0\.0\.1:\d+\/[\w-]{43}\/127\.0\.0\.1:\d+$/

/** A GET through Orca's key gateway with the placeholder in the key's header, as a program sends it. */
function viaGateway(
  url: string,
  placeholder: string
): Promise<{ status: number; gateway: string | undefined; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request(url, { headers: { 'X-Api-Key': placeholder } }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (chunk: Buffer) => chunks.push(chunk))
      res.on('end', () => {
        const gateway = res.headers['x-orca-key-gateway']
        resolve({
          status: res.statusCode ?? 0,
          gateway: typeof gateway === 'string' ? gateway : undefined,
          body: Buffer.concat(chunks).toString('utf8')
        })
      })
    })
    req.on('error', reject)
    req.end()
  })
}

/**
 * The `keys run` child: shows its whole environment as the OS reports it (`ps -E`, or /proc on
 * Linux), so a value anywhere in it would land in the output the test counts, then calls the test
 * API through its gateway address with the placeholder where the key goes.
 */
const KEYS_RUN_SCRIPT = [
  'const http = require("node:http")',
  'const seen = process.platform === "linux" ? require("node:fs").readFileSync("/proc/self/environ", "latin1").split("\\0").join("\\n") : require("node:child_process").execFileSync("ps", ["-E", "-ww", "-o", "command=", "-p", String(process.pid)], { encoding: "latin1" })',
  'console.log("environ " + seen.length + " " + seen)',
  'console.log("key=" + process.env.WEATHER_KEY)',
  'console.log("base=" + process.env.WEATHER_KEY_BASE_URL)',
  'const req = http.request(process.env.WEATHER_KEY_BASE_URL + "/v1/weather?q=Seoul", { headers: { "X-Api-Key": process.env.WEATHER_KEY } }, (res) => { let body = ""; res.on("data", (c) => { body += c }); res.on("end", () => { console.log("answer " + res.statusCode + " " + body); process.exit(3) }) })',
  'req.on("error", (error) => { console.error("request failed " + error.message); process.exit(4) })',
  'req.end()'
].join('\n')

type ApiHit = { path: string; sent: string }

/** A plain-http API on loopback that names the key it got and echoes it back, as a careless API might. */
async function startTestApi(): Promise<{
  host: string
  hits: () => ApiHit[]
  close: () => Promise<void>
}> {
  const hits: ApiHit[] = []
  const server: Server = createServer((request, response) => {
    const raw = request.headers['x-api-key']
    const sent = typeof raw === 'string' ? raw : undefined
    const name = Object.entries(VALUES).find(([, value]) => value === sent)?.[0]
    hits.push({
      path: request.url ?? '',
      sent: sent === undefined ? 'none' : (name ?? 'other')
    })
    response.writeHead(200, {
      'content-type': 'application/json',
      'x-echo': sent ?? ''
    })
    response.end(JSON.stringify({ youSent: sent ?? null }))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (address === null || typeof address === 'string') {
    throw new Error('The test API has no port.')
  }
  const { port } = address
  return {
    host: `127.0.0.1:${port}`,
    hits: () => [...hits],
    close: () => new Promise((resolve) => server.close(() => resolve()))
  }
}

test.use({
  orcaAppExtraEnv: {
    [LOOPBACK_ENV]: '1',
    // Every confirm a person would see answers yes; step 4 flips it to no.
    [APPROVAL_ENV]: 'allow',
    [BOTS_ENV]: JSON.stringify({
      [ALLOWED_BOT.token]: ALLOWED_BOT.id,
      [OTHER_BOT.token]: OTHER_BOT.id
    })
  }
})

// Why: the `keys run` child reads its environment with `ps` (or /proc), which Windows lacks.
test.skip(process.platform === 'win32', 'The keys run probe needs ps or /proc')

test('shared API keys: list, http with the key attached, bot launch and keys run through the gateway, and no value anywhere', async ({
  electronApp,
  orcaPage,
  seededRepoPath
}) => {
  // Why: about 15 CLI runs against a cold Electron app.
  test.setTimeout(180_000)
  await waitForSessionReady(orcaPage)
  await waitForActiveWorktree(orcaPage)
  const mainLog: string[] = []
  electronApp.process().stdout?.on('data', (chunk: Buffer) => mainLog.push(chunk.toString('utf8')))
  electronApp.process().stderr?.on('data', (chunk: Buffer) => mainLog.push(chunk.toString('utf8')))

  const api = await startTestApi()
  const { cli, resultOf, transcript, userDataDir, appHome, cliHome } = await createAgentCli(
    electronApp,
    seededRepoPath
  )
  const asBot = (bot: { token: string }) => ({
    ORCA_BOT_TOOLS_TOKEN: bot.token
  })
  const http = async (key: string, url: string, env: NodeJS.ProcessEnv = {}) =>
    resultOf(await cli(['http', '--key', key, url, '--json'], env))
  const addKey = async (input: ApiKeyAddInput): Promise<void> => {
    const added = await orcaPage.evaluate((args) => window.api.apiKeys.add(args), input)
    expect(added.ok).toBe(true)
  }
  const base = {
    service: 'Test API',
    allowedHosts: [api.host],
    attach: { kind: 'header', header: 'X-Api-Key' } as const,
    agentAccess: { mode: 'ask' } as const,
    allowedMethods: ['GET', 'HEAD', 'POST'] satisfies ApiKeyAddInput['allowedMethods'],
    dailyLimit: 100
  }

  try {
    await addKey({
      ...base,
      name: 'WEATHER_KEY',
      envAllowed: true,
      value: VALUES.WEATHER_KEY
    })
    await addKey({
      ...base,
      name: 'BOT_KEY',
      envAllowed: true,
      agentAccess: {
        mode: 'allow',
        callers: [{ kind: 'bot', botId: ALLOWED_BOT.id }]
      },
      value: VALUES.BOT_KEY
    })
    await addKey({
      ...base,
      name: 'HIDDEN_KEY',
      envAllowed: true,
      agentAccess: { mode: 'never' },
      value: VALUES.HIDDEN_KEY
    })
    await addKey({
      ...base,
      name: 'NOENV_KEY',
      envAllowed: false,
      value: VALUES.NOENV_KEY
    })

    // 1. keys list: names, hosts and how each is sent; no value, and the `never` key left out.
    const listed = resultOf(await cli(['keys', 'list', '--json']))
    const keys = Array.isArray(listed.keys) ? listed.keys.filter(isRecord) : []
    expect(keys.map((key) => key.name)).toEqual(['WEATHER_KEY', 'BOT_KEY', 'NOENV_KEY'])
    expect(keys[0]).toEqual({
      name: 'WEATHER_KEY',
      service: 'Test API',
      allowedHosts: [api.host],
      attach: { kind: 'header', header: 'X-Api-Key' },
      envAllowed: true,
      envName: 'WEATHER_KEY',
      allowedMethods: ['GET', 'HEAD', 'POST'],
      dailyLimit: 100,
      usedToday: 0
    })

    // 2. http --key: the API gets the key in its header; the echo comes back scrubbed.
    const called = await http('WEATHER_KEY', `http://${api.host}/v1/weather?q=Seoul`)
    expect(called).toEqual({
      status: 'ok',
      response: {
        status: 200,
        headers: expect.objectContaining({ 'x-echo': '[redacted]' }),
        body: '{"youSent":"[redacted]"}',
        bodyEncoding: 'utf8'
      }
    })
    expect(api.hits()).toEqual([{ path: '/v1/weather?q=Seoul', sent: 'WEATHER_KEY' }])

    // 3. Off the key's list: another port on the same host, and another host. Nothing is sent.
    const [, port] = api.host.split(':')
    expect((await http('WEATHER_KEY', `http://127.0.0.1:${Number(port) + 1}/`)).status).toBe(
      'host_not_allowed'
    )
    expect((await http('WEATHER_KEY', 'https://example.com/')).status).toBe('host_not_allowed')
    // A `never` key: missing from the list, and refused by name with the reason.
    const hidden = await http('HIDDEN_KEY', `http://${api.host}/`)
    expect(hidden.status).toBe('denied')
    expect(JSON.stringify(hidden)).toContain('Agent use is off for this key')
    expect(api.hits()).toHaveLength(1)

    // 4. The listed bot uses its key with no one asked, although every confirm now says no; another
    // bot and a caller with no bot are asked, and refused.
    await electronApp.evaluate((_electron, name) => {
      process.env[name] = 'deny'
    }, APPROVAL_ENV)
    expect((await http('BOT_KEY', `http://${api.host}/bot`, asBot(ALLOWED_BOT))).status).toBe('ok')
    expect((await http('BOT_KEY', `http://${api.host}/bot`, asBot(OTHER_BOT))).status).toBe(
      'denied'
    )
    expect((await http('WEATHER_KEY', `http://${api.host}/v1`)).status).toBe('denied')
    expect(api.hits()).toEqual([
      { path: '/v1/weather?q=Seoul', sent: 'WEATHER_KEY' },
      { path: '/bot', sent: 'BOT_KEY' }
    ])
    await electronApp.evaluate((_electron, name) => {
      process.env[name] = 'allow'
    }, APPROVAL_ENV)

    // 4b. What a key lets an agent do. A method the key does not allow is refused before anyone is
    // asked. A bot allowed without asking uses its key up to the daily limit; past it each use asks,
    // so with every confirm saying no the third call is refused, and once a person says yes it goes.
    const setApproval = (answer: 'allow' | 'deny') =>
      electronApp.evaluate(
        (_electron, args) => {
          process.env[args.name] = args.answer
        },
        { name: APPROVAL_ENV, answer }
      )
    const limitHitsBefore = api.hits().length
    const deleted = resultOf(
      await cli([
        'http',
        '--key',
        'WEATHER_KEY',
        '--method',
        'DELETE',
        `http://${api.host}/v1/items/7`,
        '--json'
      ])
    )
    expect(deleted.status).toBe('method_not_allowed')
    expect(JSON.stringify(deleted)).toContain('GET, HEAD, POST')
    await addKey({
      ...base,
      name: 'CAP_KEY',
      envAllowed: false,
      agentAccess: {
        mode: 'allow',
        callers: [{ kind: 'bot', botId: ALLOWED_BOT.id }]
      },
      dailyLimit: 2,
      value: VALUES.CAP_KEY
    })
    await setApproval('deny')
    for (const n of [1, 2]) {
      expect(
        (await http('CAP_KEY', `http://${api.host}/cap/${n}`, asBot(ALLOWED_BOT))).status
      ).toBe('ok')
    }
    const capped = await http('CAP_KEY', `http://${api.host}/cap/3`, asBot(ALLOWED_BOT))
    expect(capped.status).toBe('denied')
    expect(JSON.stringify(capped)).toContain('daily limit without asking is 2')
    await setApproval('allow')
    expect((await http('CAP_KEY', `http://${api.host}/cap/4`, asBot(ALLOWED_BOT))).status).toBe(
      'ok'
    )
    expect(api.hits().slice(limitHitsBefore)).toEqual([
      { path: '/cap/1', sent: 'CAP_KEY' },
      { path: '/cap/2', sent: 'CAP_KEY' },
      { path: '/cap/4', sent: 'CAP_KEY' }
    ])
    const capListed = resultOf(await cli(['keys', 'list', '--json']))
    const capKey = (Array.isArray(capListed.keys) ? capListed.keys.filter(isRecord) : []).find(
      (key) => key.name === 'CAP_KEY'
    )
    expect(capKey).toMatchObject({ dailyLimit: 2, usedToday: 3 })
    const limitRecords = (
      (await orcaPage.evaluate(() => window.api.apiKeys.listAudit({}))) ?? []
    ).map((record) => `${record.keyName} ${record.method} ${record.approval} ${record.result}`)
    console.log(`[api-keys-e2e] limit records ${JSON.stringify(limitRecords)}`)
    expect(limitRecords).toEqual(
      expect.arrayContaining([
        'WEATHER_KEY DELETE none method_not_allowed',
        'CAP_KEY GET allow-rule 200',
        'CAP_KEY GET denied denied',
        'CAP_KEY GET dialog 200'
      ])
    )

    // 5. A bot launch's env, through the same path a launch takes: only keys that allow that bot and
    // may be used by programs, each as a placeholder and a gateway address. Only what each variable
    // holds comes back here (`value` would be the key), plus the gateway address itself.
    await expect
      .poll(() => electronApp.evaluate(() => '__orcaE2eApiKeysBotLaunchEnv' in globalThis))
      .toBe(true)
    const launchEnv = (botId: string, agent: string) =>
      electronApp.evaluate(
        async (_electron, args) => {
          type Hook = (launch: { botId: string; agent: string }) => Promise<{
            env: Record<string, string>
            commandEnv: Record<string, string>
          }>
          // api-keys-e2e-hook.ts installs this global in e2e builds; the poll above waited for it.
          const scope: typeof globalThis & { __orcaE2eApiKeysBotLaunchEnv?: Hook } = globalThis
          const hook = scope.__orcaE2eApiKeysBotLaunchEnv
          if (!hook) {
            throw new Error('The API keys e2e hook is not installed.')
          }
          const launched = await hook({ botId: args.botId, agent: args.agent })
          const values = Object.values(args.values)
          const keyed = (env: Record<string, string>) =>
            Object.fromEntries(
              Object.entries(env)
                .filter(([name]) => Object.keys(args.values).some((key) => name.startsWith(key)))
                .map(([name, value]) => [
                  name,
                  values.some((secret) => value.includes(secret))
                    ? 'value'
                    : value === `orca-placeholder-send-through-${name}_BASE_URL`
                      ? 'placeholder'
                      : name.endsWith('_BASE_URL')
                        ? 'gateway'
                        : 'other'
                ])
            )
          const all = { ...launched.env, ...launched.commandEnv }
          return {
            env: keyed(launched.env),
            commandEnv: keyed(launched.commandEnv),
            anyValue: Object.values(all).some((text) =>
              values.some((secret) => text.includes(secret))
            ),
            gateway: all.BOT_KEY_BASE_URL ?? null
          }
        },
        { botId, agent, values: VALUE_BY_NAME }
      )
    const claudeLaunch = await launchEnv(ALLOWED_BOT.id, 'claude')
    expect(claudeLaunch).toEqual({
      env: { BOT_KEY: 'placeholder', BOT_KEY_BASE_URL: 'gateway' },
      commandEnv: {},
      anyValue: false,
      gateway: expect.stringMatching(GATEWAY_URL)
    })
    // Codex saves its own env to disk, so its key's variables go only to the commands it runs.
    expect(await launchEnv(ALLOWED_BOT.id, 'codex')).toMatchObject({
      env: {},
      commandEnv: { BOT_KEY: 'placeholder', BOT_KEY_BASE_URL: 'gateway' },
      anyValue: false
    })
    expect(await launchEnv(OTHER_BOT.id, 'claude')).toEqual({
      env: {},
      commandEnv: {},
      anyValue: false,
      gateway: null
    })
    // The bot's address reaches the API with the real key, and the echo comes back scrubbed.
    const botCall = await viaGateway(
      `${claudeLaunch.gateway}/bot-gateway`,
      placeholderOf('BOT_KEY')
    )
    expect([botCall.status, botCall.body]).toEqual([200, '{"youSent":"[redacted]"}'])
    expect(api.hits().at(-1)).toEqual({ path: '/bot-gateway', sent: 'BOT_KEY' })
    // Each request through a gateway address counts toward the key's daily limit. With the limit
    // lowered to today's count (narrowing needs no confirm), the next one is refused with 429 and
    // nobody is asked.
    const botListed = resultOf(await cli(['keys', 'list', '--json']))
    const botUsedToday = Number(
      (Array.isArray(botListed.keys) ? botListed.keys.filter(isRecord) : []).find(
        (key) => key.name === 'BOT_KEY'
      )?.usedToday
    )
    expect(botUsedToday).toBeGreaterThan(0)
    const lowered = await orcaPage.evaluate(async (dailyLimit) => {
      const list = await window.api.apiKeys.list()
      const key = list.ok ? list.value.find((entry) => entry.name === 'BOT_KEY') : undefined
      if (!key) {
        return false
      }
      const saved = await window.api.apiKeys.update({
        id: key.id,
        name: key.name,
        service: key.service,
        allowedHosts: key.allowedHosts,
        attach: key.attach,
        envAllowed: key.envAllowed,
        ...(key.envName ? { envName: key.envName } : {}),
        agentAccess: key.agentAccess ?? { mode: 'ask' },
        allowedMethods: key.allowedMethods,
        dailyLimit
      })
      return saved.ok
    }, botUsedToday)
    expect(lowered).toBe(true)
    const overHitsBefore = api.hits().length
    const overLimit = await viaGateway(
      `${claudeLaunch.gateway}/bot-over-limit`,
      placeholderOf('BOT_KEY')
    )
    expect([overLimit.status, overLimit.gateway]).toEqual([429, 'daily_limit_reached'])
    expect(overLimit.body).toContain(`daily limit of ${botUsedToday} uses`)
    expect(api.hits()).toHaveLength(overHitsBefore)

    // 6. keys run: the script's env holds only the placeholder and its gateway address; its request
    // through the address reaches the API with the real key, and the echo comes back scrubbed. The
    // script is a file: Orca refuses a command too long to show the user in full.
    const keysRunScript = path.join(cliHome, 'keys-run-script.cjs')
    writeFileSync(keysRunScript, KEYS_RUN_SCRIPT)
    const ran = await cli([
      'keys',
      'run',
      '--key',
      'WEATHER_KEY',
      '--',
      process.execPath,
      keysRunScript
    ])
    expect(ran.code).toBe(3)
    expect(ran.stdout).toMatch(/^environ [1-9]\d+ /)
    expect(ran.stdout).toContain(`WEATHER_KEY=${placeholderOf('WEATHER_KEY')}`)
    expect(ran.stdout).toContain(`key=${placeholderOf('WEATHER_KEY')}\n`)
    expect(ran.stdout).toContain('answer 200 {"youSent":"[redacted]"}')
    expect(api.hits().at(-1)).toEqual({ path: '/v1/weather?q=Seoul', sent: 'WEATHER_KEY' })
    const runGateway = /^base=(.+)$/m.exec(ran.stdout)?.[1] ?? ''
    expect(runGateway).toMatch(GATEWAY_URL)
    // The script exited, so its address no longer works, and nothing more reaches the API.
    const hitsBefore = api.hits().length
    const late = await viaGateway(`${runGateway}/late`, placeholderOf('WEATHER_KEY'))
    expect([late.status, late.gateway]).toEqual([401, 'grant_ended'])
    expect(api.hits()).toHaveLength(hitsBefore)
    // A key kept from programs is refused before anything runs.
    const refused = await cli([
      'keys',
      'run',
      '--key',
      'NOENV_KEY',
      '--json',
      '--',
      process.execPath,
      keysRunScript
    ])
    expect(refused.code).toBe(1)
    expect(`${refused.stdout}${refused.stderr}`).toContain('env_not_allowed')
    expect(refused.stdout).not.toContain('environ ')

    // 7. The sealed record: one line per use, readable only through Settings.
    const records = (await orcaPage.evaluate(() => window.api.apiKeys.listAudit({}))) ?? []
    const lines = records.map((record) => ({
      keyName: record.keyName,
      action: record.action,
      approval: record.approval,
      result: record.result,
      ...(record.launch ? { launch: record.launch } : {}),
      ...(record.program ? { program: record.program } : {})
    }))
    console.log(`[api-keys-e2e] records ${JSON.stringify(lines)}`)
    expect(lines).toContainEqual({
      keyName: 'WEATHER_KEY',
      action: 'key-http',
      approval: 'dialog',
      result: '200'
    })
    expect(lines).toContainEqual({
      keyName: 'BOT_KEY',
      action: 'key-http',
      approval: 'allow-rule',
      result: '200'
    })
    expect(lines).toContainEqual({
      keyName: 'BOT_KEY',
      action: 'key-env',
      approval: 'allow-rule',
      result: 'granted',
      launch: 'bot-launch'
    })
    expect(lines).toContainEqual({
      keyName: 'BOT_KEY',
      action: 'key-http',
      approval: 'allow-rule',
      result: '200',
      launch: 'bot-launch'
    })
    expect(lines).toContainEqual({
      keyName: 'BOT_KEY',
      action: 'key-http',
      approval: 'denied',
      result: 'daily_limit_reached',
      launch: 'bot-launch'
    })
    expect(lines).toContainEqual({
      keyName: 'WEATHER_KEY',
      action: 'key-env',
      approval: 'dialog',
      result: 'granted',
      launch: 'keys-run',
      program: path.basename(process.execPath)
    })
    expect(lines).toContainEqual({
      keyName: 'WEATHER_KEY',
      action: 'key-http',
      approval: 'dialog',
      result: '200',
      launch: 'keys-run',
      program: path.basename(process.execPath)
    })
    expect(lines).toContainEqual(
      expect.objectContaining({
        keyName: 'NOENV_KEY',
        result: 'env_not_allowed'
      })
    )
    const auditFiles = filesUnder(userDataDir).filter((file) =>
      file.endsWith('agent-key-audit.log')
    )
    expect(auditFiles).toHaveLength(1)
    const raw = readFileSync(auditFiles[0]).toString('latin1')
    // A use that went ahead is two lines, its `started` attempt and its outcome; a refusal is one.
    // Every use here finished, so the read shows its outcome and none reads `started`.
    const keyUses = records.filter((record) => record.useId !== undefined)
    expect(keyUses.filter((record) => record.result === 'started')).toEqual([])
    expect(raw.split('\n').filter(Boolean)).toHaveLength(records.length + keyUses.length)
    expect(raw).not.toContain('"approval"')
    expect(raw).not.toContain('WEATHER_KEY')

    // Settings renders those records: the key's editor lists its agent uses.
    await orcaPage.evaluate(() => {
      const state = window.__store!.getState()
      state.openSettingsTarget({ pane: 'api-keys', repoId: null })
      state.openSettingsPage()
    })
    await orcaPage
      .getByRole('listitem')
      .filter({ hasText: 'WEATHER_KEY' })
      .getByRole('button', { name: 'Edit key' })
      .click()
    const editor = orcaPage.getByRole('dialog')
    const uses = editor.getByRole('listitem')
    await expect(
      uses.filter({ hasText: 'Approved in a dialog' }).filter({ hasText: /200$/ }).first()
    ).toBeVisible()
    await expect(
      uses.filter({ hasText: `Granted to ${path.basename(process.execPath)}` }).first()
    ).toBeVisible()
    await editor.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(editor).toBeHidden()

    // 8. No made-up key anywhere outside the sealed key file: CLI output (the script's whole
    // environment included), the app's logs, any file.
    const agentVisible = transcript.join('\n')
    const logs = mainLog.join('')
    const diskHits = filesWithHits(
      [...filesUnder(userDataDir), ...filesUnder(appHome), ...filesUnder(cliHome)],
      countValues
    ).map((file) => path.relative(path.dirname(userDataDir), file))
    console.log(
      `[api-keys-e2e] cli runs=${transcript.length} cliOutputHits=${countValues(agentVisible)} mainLogHits=${countValues(logs)} auditBytes=${raw.length} auditHits=${countValues(raw)} diskFilesWithValue=${JSON.stringify(diskHits)}`
    )
    expect(countValues(agentVisible)).toBe(0)
    expect(countValues(logs)).toBe(0)
    expect(countValues(raw)).toBe(0)
    expect(diskHits).toEqual([])
  } finally {
    await api.close()
  }
})
