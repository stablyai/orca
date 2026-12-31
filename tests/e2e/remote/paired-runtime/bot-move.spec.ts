/**
 * Moving a bot to a paired computer from its settings, the way its owner does. This desktop (A) is
 * paired to a headless server (B). The bot arrives with its chat and schedule, runs on B, and A keeps
 * only its package; then it moves back in place of that. Another bot's move is cancelled and it goes on where it was. At no
 * moment is a bot unpaused on both. Both agents are the repo's stream-json Claude stub.
 */
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  _electron as electron,
  expect,
  type ElectronApplication,
  type Page
} from '@stablyai/playwright-test'
import { test } from '../../desktop/electron-fixtures/orca-app'
import { stopServeElectronAppForE2E } from '../../desktop/electron-fixtures/electron-process-shutdown'
import { structuredAgentSessionCreateParams } from '#shared/agent-session/lifecycle/operations/structured-agent-session-create'
import { getOrcaElectronLaunchArgs } from '../../desktop/electron-fixtures/electron-launch-args'
import { getE2ECompletedOnboardingProfile } from '../../desktop/electron-fixtures/e2e-completed-onboarding-profile'
import { createElectronHomeIsolation } from '../../desktop/electron-fixtures/electron-home-isolation'

type Bot = {
  id: string
  name: string
  paused: boolean
  folder: string
  folderWorkspaceId: string
  chatSessionId: string | null
  move?: { id: string; role: 'leaving' | 'arriving' }
}

/** A `claude` that runs the repo's stream-json stub. */
function claudeStub(folder: string): string {
  const script = path.join(process.cwd(), 'tests', 'e2e', 'fixtures', 'structured-claude-stub.cjs')
  const command = path.join(folder, 'claude')
  const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`
  writeFileSync(
    command,
    `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(script)} ${quote(path.join(folder, 'launches.jsonl'))} "$@"\n`
  )
  chmodSync(command, 0o755)
  return command
}

type Server = {
  app: ElectronApplication
  userDataDir: string
  env: NodeJS.ProcessEnv
  pairingUrl: string
}

/** Computer B: a headless server in its own isolated profile, its agent the stub. */
async function startServer(root: string, stub: string): Promise<Server> {
  const userDataDir = mkdtempSync(path.join(root, 'host-b-'))
  const profile = getE2ECompletedOnboardingProfile()
  writeFileSync(
    path.join(userDataDir, 'orca-data.json'),
    JSON.stringify({
      ...profile,
      settings: { ...profile.settings, agentCmdOverrides: { claude: stub } }
    })
  )
  const { ELECTRON_RUN_AS_NODE: _unused, ...cleanEnv } = process.env
  void _unused
  const isolation = createElectronHomeIsolation({
    inheritedEnv: cleanEnv,
    launchEnv: { NODE_ENV: 'development', ORCA_E2E_HEADLESS: '1', ORCA_BACKGROUND_LAUNCH: '1' },
    extraEnv: {},
    userDataDir
  })
  const app = await electron.launch({
    args: [
      ...getOrcaElectronLaunchArgs(path.join(process.cwd(), 'out', 'main', 'index.js'), false),
      '--serve',
      '--serve-json',
      '--serve-port',
      '6811',
      '--serve-pairing-address',
      '127.0.0.1'
    ],
    env: Object.fromEntries(
      Object.entries(isolation.env).filter(
        (entry): entry is [string, string] => entry[1] !== undefined
      )
    )
  })
  // A server that never says it is ready is stopped here, since the caller never gets it back.
  try {
    const stdout = app.process().stdout!
    let text = ''
    const pairingUrl = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`host-b not ready: ${text}`)), 120_000)
      stdout.on('data', (chunk: Buffer) => {
        text += chunk.toString('utf8')
        const match = /"url"\s*:\s*"(orca:\/\/[^"]+)"/.exec(text)
        if (match) {
          clearTimeout(timer)
          resolve(match[1]!)
        }
      })
    })
    return { app, userDataDir, env: isolation.env, pairingUrl }
  } catch (error) {
    await stopServeElectronAppForE2E(app).catch(() => undefined)
    throw error
  }
}

/** A call on this desktop's own runtime, as its windows make it: the owner's. */
async function local<T>(page: Page, method: string, params: unknown): Promise<T> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each caller names the method whose result it reads, as the CLI's typed calls do.
  return page.evaluate(
    async ({ method, params }) => {
      const response = await window.api.runtime.call({ method, params })
      if (!response.ok) {
        throw new Error(JSON.stringify(response.error))
      }
      return response.result
    },
    { method, params }
  ) as Promise<T>
}

/** A call on computer B over this desktop's pairing, as its windows make it. */
async function onB<T>(
  page: Page,
  environmentId: string,
  method: string,
  params: unknown
): Promise<T> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each caller names the method whose result it reads, as the CLI's typed calls do.
  return page.evaluate(
    async ({ environmentId, method, params }) => {
      const response = await window.api.runtimeEnvironments.call({
        selector: environmentId,
        method,
        params
      })
      if (!response.ok) {
        throw new Error(JSON.stringify(response.error))
      }
      return response.result
    },
    { environmentId, method, params }
  ) as Promise<T>
}

/** A chat of the bot's on this desktop, resumed from a Claude transcript that opens with `prompt`. */
async function resumedChat(
  page: Page,
  paths: { home: string; userData: string },
  bot: Bot,
  prompt: string
): Promise<string> {
  const cwd = path.join(paths.userData, 'bots', bot.folder)
  const providerSessionId = randomUUID()
  const turn = (role: 'user' | 'assistant', text: string, parentUuid: string | null) => ({
    type: role,
    uuid: randomUUID(),
    parentUuid,
    sessionId: providerSessionId,
    cwd,
    timestamp: '2026-12-01T09:00:00.000Z',
    message: { role, content: [{ type: 'text', text }] }
  })
  const asked = turn('user', prompt, null)
  const project = path.join(paths.home, '.claude', 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'))
  mkdirSync(project, { recursive: true })
  writeFileSync(
    path.join(project, `${providerSessionId}.jsonl`),
    [asked, turn('assistant', 'Done.', asked.uuid)]
      .map((line) => `${JSON.stringify(line)}\n`)
      .join('')
  )
  const sessionId = randomUUID()
  await local(
    page,
    'agentSession.create',
    structuredAgentSessionCreateParams({
      sessionId,
      worktree: `id:folder:${bot.folderWorkspaceId}`,
      agent: 'claude',
      resumeFrom: { providerSessionId },
      randomUuid: randomUUID
    })
  )
  return sessionId
}

type Move = { id: string; botId: string; state: string; newBotId: string | null; error?: unknown }

test('a bot moves to a paired computer and back, and lives on one of them at a time', async ({
  orcaPage: page,
  electronApp
}) => {
  // Two Orcas start, pair and move bots three times: well past the default per-test timeout.
  test.setTimeout(300_000)
  const root = mkdtempSync(path.join(os.tmpdir(), 'orca-bot-move-'))
  const stubFolder = path.join(root, 'stub')
  mkdirSync(stubFolder)
  const stub = claudeStub(stubFolder)
  let server: Server | null = null
  try {
    await page.evaluate(async (command) => {
      await window.__store!.getState().updateSettings({ agentCmdOverrides: { claude: command } })
    }, stub)
    server = await startServer(root, stub)
    const environmentId = await page.evaluate(async (pairingUrl) => {
      const added = await window.api.runtimeEnvironments.addFromPairingCode({
        name: 'host-b',
        pairingCode: pairingUrl
      })
      window.__store!.getState().setRuntimeEnvironments(await window.api.runtimeEnvironments.list())
      await window.__store!.getState().refreshRuntimeEnvironmentStatus(added.environment.id)
      return added.environment.id
    }, server.pairingUrl)
    const botsOn = async (where: 'a' | 'b'): Promise<Bot[]> =>
      (where === 'a'
        ? await local<{ bots: Bot[] }>(page, 'bots.list', {})
        : await onB<{ bots: Bot[] }>(page, environmentId, 'bots.list', {})
      ).bots
    const awake = async (name: string): Promise<string[]> => {
      const [onA, onServer] = await Promise.all([botsOn('a'), botsOn('b')])
      return [
        ...onA.filter((bot) => bot.name === name && !bot.paused).map(() => 'a'),
        ...onServer.filter((bot) => bot.name === name && !bot.paused).map(() => 'b')
      ]
    }
    /** Follows a move to its end; the bot must never be awake on both computers. */
    const finish = async (moveId: string, name: string): Promise<Move> => {
      let last: Move | undefined
      await expect
        .poll(
          async () => {
            expect((await awake(name)).length).toBeLessThanOrEqual(1)
            const { moves } = await local<{ moves: Move[] }>(page, 'bots.move.list', {})
            last = moves.find((move) => move.id === moveId)
            return last?.error ? JSON.stringify(last) : last?.state
          },
          { timeout: 90_000, intervals: [200] }
        )
        .toBe('done')
      return last!
    }

    const { bot: mover } = await local<{ bot: Bot }>(page, 'bots.create', {
      name: 'mover',
      agent: 'claude',
      takingOver: true
    })
    await local(page, 'automation.create', {
      name: 'Morning digest',
      prompt: 'Sum up yesterday',
      agentId: 'claude',
      bot: { botId: mover.id, runsIn: 'new', resultsTo: 'chat' },
      rrule: 'FREQ=DAILY;BYHOUR=9',
      dtstart: Date.now(),
      enabled: true
    })
    // One on another agent than the bot's.
    await local(page, 'automation.create', {
      name: 'Codex review',
      prompt: 'Review the week',
      agentId: 'codex',
      bot: { botId: mover.id, runsIn: 'new', resultsTo: 'none', agentSetup: { agent: 'codex' } },
      rrule: 'FREQ=DAILY;BYHOUR=10',
      dtstart: Date.now(),
      enabled: true
    })
    const paths = await electronApp.evaluate(({ app }) => ({
      home: app.getPath('home'),
      userData: app.getPath('userData')
    }))
    const closedChat = await resumedChat(page, paths, mover, 'Plan the week')
    await expect(
      local(page, 'bots.chats.close', { bot: mover.id, chatIds: [closedChat] })
    ).resolves.toMatchObject({ chats: [{ status: 'closed' }] })
    writeFileSync(path.join(paths.userData, 'bots', mover.folder, 'MEMORY.md'), '- likes tea\n')

    // The owner opens Settings, Computer, and presses Move… and Move.
    await page.evaluate((botId) => {
      const state = window.__store!.getState()
      state.openSettingsTarget({ pane: 'bots', repoId: null, sectionId: botId })
      state.openSettingsPage()
    }, mover.id)
    await page.locator('[data-settings-page="computer"]').first().click()
    await page.getByRole('button', { name: 'Move…' }).click()
    await expect(page.getByText('Moves with it')).toBeVisible()
    await page.getByRole('button', { name: 'Move', exact: true }).click()
    await expect
      .poll(async () => (await local<{ moves: Move[] }>(page, 'bots.move.list', {})).moves.length)
      .toBe(1)
    const [started] = (await local<{ moves: Move[] }>(page, 'bots.move.list', {})).moves
    const moved = await finish(started!.id, 'mover')

    // It is on B, awake, with its chat, memory and schedule; A has none of it left running.
    expect((await botsOn('a')).some((bot) => bot.id === mover.id)).toBe(false)
    const onServer = (await botsOn('b')).find((bot) => bot.id === moved.newBotId)!
    expect(onServer).toMatchObject({ name: 'mover', paused: false })
    expect(onServer.move).toBeUndefined()
    const { chats } = await onB<{ chats: { home: boolean; closed: boolean }[] }>(
      page,
      environmentId,
      'bots.chats',
      { botId: onServer.id, all: true }
    )
    expect(chats.filter((chat) => !chat.home)).toEqual([expect.objectContaining({ closed: true })])
    const { automations } = await onB<{
      automations: {
        name: string
        enabled: boolean
        agentId: string
        bot?: { botId: string; resultsTo: unknown }
      }[]
    }>(page, environmentId, 'automation.list', {})
    expect(
      automations
        .filter((automation) => automation.bot?.botId === onServer.id)
        .map(({ name, enabled, agentId, bot }) => ({
          name,
          enabled,
          agentId,
          resultsTo: bot?.resultsTo
        }))
        .sort((left, right) => left.name.localeCompare(right.name))
    ).toEqual([
      { name: 'Codex review', enabled: true, agentId: 'codex', resultsTo: 'none' },
      { name: 'Morning digest', enabled: true, agentId: 'claude', resultsTo: 'chat' }
    ])
    expect(existsSync(path.join(server.userDataDir, 'bots', onServer.folder, 'MEMORY.md'))).toBe(
      true
    )
    // The settings follow the bot.
    await expect(page.getByText('Moved and running')).toBeVisible()

    // A keeps the package, and the page offers only to move back.
    const kept = path.join(paths.userData, 'bot-moves', moved.id)
    const keptState = () => JSON.parse(readFileSync(path.join(kept, 'from.json'), 'utf8'))
    expect(keptState()).toMatchObject({ finished: true })
    expect(keptState().replaced).toBeUndefined()
    expect(existsSync(path.join(kept, 'outbox', 'bot.orcamove'))).toBe(true)
    await expect(page.getByText('Original computer')).toBeVisible()

    // The owner presses Move back, and again to confirm.
    await page.getByRole('button', { name: 'Move back', exact: true }).click()
    await expect(page.getByText('The latest moves back with it')).toBeVisible()
    await page.getByRole('button', { name: 'Move back', exact: true }).click()
    const readBack = async () =>
      (await local<{ moves: Move[] }>(page, 'bots.move.list', {})).moves.find(
        (move) => move.botId === onServer.id
      )
    await expect.poll(async () => (await readBack()) !== undefined).toBe(true)
    await finish((await readBack())!.id, 'mover')
    expect(await awake('mover')).toEqual(['a'])
    expect((await botsOn('b')).some((bot) => bot.name === 'mover')).toBe(false)
    expect(keptState()).toMatchObject({ replaced: true })
    // Only the last move is listed, and it offers nothing to bring back.
    expect((await local<{ moves: Move[] }>(page, 'bots.move.list', {})).moves).toHaveLength(1)
    await expect(page.getByText('Moved back and running')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Move back', exact: true })).toHaveCount(0)

    // A cancelled move leaves the bot as it was, and nothing on B.
    const { bot: stayer } = await local<{ bot: Bot }>(page, 'bots.create', {
      name: 'stayer',
      agent: 'claude',
      takingOver: true
    })
    const { move: cancelled } = await local<{ move: Move }>(page, 'bots.move.start', {
      botId: stayer.id,
      from: null,
      to: environmentId,
      schedulesOn: true
    })
    await local(page, 'bots.move.act', { moveId: cancelled.id, action: 'cancel' })
    await expect
      .poll(async () => (await botsOn('a')).find((bot) => bot.id === stayer.id), {
        timeout: 60_000
      })
      .toMatchObject({ name: 'stayer', paused: false })
    await expect
      .poll(async () => (await botsOn('b')).some((bot) => bot.name === 'stayer'))
      .toBe(false)
    expect((await botsOn('a')).find((bot) => bot.id === stayer.id)?.move).toBeUndefined()
  } finally {
    if (server) {
      await stopServeElectronAppForE2E(server.app).catch(() => undefined)
      rmSync(server.userDataDir, { recursive: true, force: true })
    }
    rmSync(root, { recursive: true, force: true })
  }
})
