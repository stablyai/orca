import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import type { Page } from '@stablyai/playwright-test'
import { test as appTest } from '../desktop/electron-fixtures/orca-app'
import { expect } from '@stablyai/playwright-test'

const fakeAgy = String.raw`#!/usr/bin/env node
const fs = require('node:fs')
if (process.argv.includes('--version')) {
  process.stdout.write('agy 1.5.17\n')
  process.exit(0)
}
let buffer = ''
let sessionNumber = 0
const rulesFile = process.env.ORCA_E2E_FAKE_ACP_LOG + '.rules'
function savedRules() {
  try { return JSON.parse(fs.readFileSync(rulesFile, 'utf8')) } catch { return {} }
}
function emit(value) { process.stdout.write(JSON.stringify(value) + '\n') }
function record(value) {
  const file = process.env.ORCA_E2E_FAKE_ACP_LOG
  if (file) fs.appendFileSync(file, JSON.stringify(value) + '\n')
}
process.stdin.setEncoding('utf8')
process.stdin.on('data', async chunk => {
  buffer += chunk
  for (;;) {
    const at = buffer.indexOf('\n')
    if (at < 0) break
    const line = buffer.slice(0, at)
    buffer = buffer.slice(at + 1)
    if (!line) continue
    const request = JSON.parse(line)
    if (request.id === undefined) continue
    const { id, method, params = {} } = request
    record({ method, cwd: process.cwd() })
    if (method === 'initialize') {
      emit({ jsonrpc: '2.0', id, result: {
        protocolVersion: 1,
        agentInfo: { name: 'Antigravity ACP Server', version: '1.5.17' },
        agentCapabilities: { loadSession: true, sessionCapabilities: { list: {}, resume: {} }, _meta: { antigravity: { systemPrompt: { append: true } } } }
      } })
    } else if (method === 'session/list') {
      emit({ jsonrpc: '2.0', id, result: { sessions: [] } })
    } else if (method === 'session/new') {
      sessionNumber += 1
      const systemPrompt = params._meta?.antigravity?.systemPrompt?.append ?? ''
      const sessionId = 'orca-e2e-session-' + sessionNumber
      const rules = savedRules()
      rules[sessionId] = {
        concise: systemPrompt.includes('Owner prefers concise answers.'),
        detailed: systemPrompt.includes('Owner prefers detailed answers.'),
        example: systemPrompt.includes('Include one concrete example.')
      }
      fs.writeFileSync(rulesFile, JSON.stringify(rules))
      record({ method: 'session/new-readback', cwd: process.cwd(), receivedOwnerRules: systemPrompt.includes('Owner prefers detailed answers.') && systemPrompt.includes('Include one concrete example.') })
      emit({ jsonrpc: '2.0', id, result: {
        sessionId,
        configOptions: [
          { id: 'mode', name: 'Permission mode', type: 'select', category: 'mode', currentValue: 'default', options: [{ value: 'default', name: 'Default' }] },
          { id: 'model', name: 'Model', type: 'select', category: 'model', currentValue: 'synthetic-model', options: [{ value: 'synthetic-model', name: 'Synthetic model' }] }
        ],
        models: { currentModelId: 'synthetic-model', availableModels: [{ modelId: 'synthetic-model', name: 'Synthetic model' }] }
      } })
    } else if (method === 'session/prompt') {
      const text = JSON.stringify(params)
      const review = text.includes('Review the owner-authored chat messages below')
      record({ method: 'session/prompt-classification', sessionId: params.sessionId, knownSessions: Object.keys(savedRules()), review, ownerPreferenceSeen: text.includes('I prefer concise answers.'), correctionPreferenceSeen: /use detailed answers instead of concise ones/i.test(text), examplePreferenceSeen: /always include one concrete example/i.test(text) })
      const reviewGate = process.env.ORCA_E2E_FAKE_ACP_GATE
      if (review && reviewGate && fs.existsSync(reviewGate)) {
        record({ method: 'review-held' })
        await new Promise(resolve => {
          const timer = setInterval(() => {
            if (!fs.existsSync(reviewGate)) { clearInterval(timer); resolve() }
          }, 25)
        })
      }
      const concise = text.includes('I prefer concise answers.')
      const correction = text.includes('use detailed answers instead of concise ones')
      const example = /always include one concrete example/i.test(text)
      const response = review
        ? JSON.stringify(correction
          ? {
              guidance: ['Include one concrete example.'],
              replacements: [{ from: 'Owner prefers concise answers.', to: 'Owner prefers detailed answers.' }]
            }
          : { guidance: [...(concise ? ['Owner prefers concise answers.'] : []), ...(example ? ['Include one concrete example.'] : [])] })
        : (() => {
            const rules = savedRules()[params.sessionId] ?? {}
            return rules.detailed && rules.example
              ? 'I will use detailed answers and include one concrete example.'
              : rules.detailed
                ? 'I will use detailed answers.'
                : rules.concise && rules.example
                  ? 'I will keep replies concise and include one concrete example.'
              : rules.concise
                ? 'I will keep replies concise.'
                : 'Synthetic provider received the owner message.'
          })()
      emit({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: response } } } })
      emit({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } })
    } else if (method === 'session/set_config_option') {
      const category = params.configId === 'model' ? 'model' : 'mode'
      const value = String(params.value ?? (category === 'model' ? 'synthetic-model' : 'default'))
      emit({ jsonrpc: '2.0', id, result: { configOptions: [
        { id: 'mode', name: 'Permission mode', type: 'select', category: 'mode', currentValue: category === 'mode' ? value : 'default', options: [{ value: 'default', name: 'Default' }] },
        { id: 'model', name: 'Model', type: 'select', category: 'model', currentValue: category === 'model' ? value : 'synthetic-model', options: [{ value: 'synthetic-model', name: 'Synthetic model' }] }
      ] } })
    } else {
      emit({ jsonrpc: '2.0', id, result: {} })
    }
  }
})
`

const test = appTest.extend({
  // Seed a disposable credential marker; the fake ACP process never authenticates externally.
  orcaAppExtraEnv: { ORCA_E2E_FAKE_ANTIGRAVITY_AUTH: '1' },
  // oxlint-disable-next-line no-empty-pattern -- Playwright fixture callbacks require object destructuring here.
  launchEnv: async ({}, provideFixture, testInfo) => {
    mkdirSync(testInfo.outputDir, { recursive: true })
    const bin = mkdtempSync(join(testInfo.outputDir, 'fake-provider-bin-'))
    const executable = join(bin, 'agy')
    const trace = join(testInfo.outputDir, 'fake-provider-trace.jsonl')
    writeFileSync(executable, fakeAgy, { mode: 0o700 })
    chmodSync(executable, 0o700)
    try {
      await provideFixture({
        PATH: `${bin}:${process.env.PATH ?? ''}`,
        ORCA_E2E_FAKE_ACP_LOG: trace,
        ORCA_E2E_FAKE_ACP_GATE: join(testInfo.outputDir, 'hold-review')
      })
    } finally {
      rmSync(bin, { recursive: true, force: true })
    }
  }
})

async function runtimeCall(page: Page, method: string, params?: unknown): Promise<unknown> {
  return page.evaluate(
    async ({ method, params }) => {
      const result = await window.api.runtime.call({ method, params })
      if (!result.ok) {
        throw new Error(`${result.error.code}: ${result.error.message}`)
      }
      return result.result
    },
    { method, params }
  )
}

function requireRuntimeResult<T>(value: unknown, isResult: (value: unknown) => value is T): T {
  if (!isResult(value)) {
    throw new Error('Runtime returned an unexpected result')
  }
  return value
}

function isStartedChat(value: unknown): value is { sessionId: string } {
  return (
    typeof value === 'object' &&
    value !== null &&
    'sessionId' in value &&
    typeof value.sessionId === 'string'
  )
}

function isCreatedBot(value: unknown): value is { bot: { id: string; folder: string } } {
  return (
    typeof value === 'object' &&
    value !== null &&
    'bot' in value &&
    typeof value.bot === 'object' &&
    value.bot !== null &&
    'id' in value.bot &&
    typeof value.bot.id === 'string' &&
    'folder' in value.bot &&
    typeof value.bot.folder === 'string'
  )
}

function isRuntimeSettings(
  value: unknown
): value is { settings: { learnFromClosedBotChats: boolean } } {
  return (
    typeof value === 'object' &&
    value !== null &&
    'settings' in value &&
    typeof value.settings === 'object' &&
    value.settings !== null &&
    'learnFromClosedBotChats' in value.settings &&
    typeof value.settings.learnFromClosedBotChats === 'boolean'
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

async function openNewBotChat(page: Page, botId: string): Promise<string> {
  const opened = requireRuntimeResult(
    await runtimeCall(page, 'bots.session.start', { botId, agent: 'antigravity' }),
    isStartedChat
  )
  await runtimeCall(page, 'bots.chats.open', {
    bot: botId,
    chatId: opened.sessionId,
    focus: true
  })
  return opened.sessionId
}

async function closeSessionTab(page: Page, sessionId: string): Promise<void> {
  const targetTab = await page.evaluate(
    ({ sessionId }) => {
      const tab = Object.values(window.__store!.getState().unifiedTabsByWorktree)
        .flat()
        .find((candidate) => candidate.entityId === sessionId)
      return tab ? { id: tab.id } : null
    },
    { sessionId }
  )
  if (!targetTab) {
    throw new Error(`No native chat tab found for session ${sessionId}`)
  }
  const close = page
    .locator(`[data-tab-id="${targetTab.id}"] [data-tab-close-button="true"]`)
    .filter({ visible: true })
    .first()
  const tab = page.locator(`[data-tab-id="${targetTab.id}"]`)
  await expect(close).toBeVisible()
  await close.click()
  await expect(tab).toHaveCount(0)
  await expect
    .poll(() =>
      page.evaluate(
        ({ sessionId }) =>
          Object.values(window.__store!.getState().unifiedTabsByWorktree)
            .flat()
            .some((tab) => tab.entityId === sessionId),
        { sessionId }
      )
    )
    .toBe(false)
}

test.skip(process.platform === 'win32', 'The synthetic ACP fixture uses a POSIX launcher')

test('native × close reviews owner side chats once per new input, then loads guidance in the next chat', async ({
  electronApp,
  orcaPage
}) => {
  const profile = await electronApp.evaluate(({ app }) => ({
    userData: app.getPath('userData'),
    home: app.getPath('home')
  }))
  expect(resolve(profile.home)).not.toBe(resolve(homedir()))
  expect(resolve(profile.userData)).toContain('orca-e2e-userdata-')

  const initial = await orcaPage.evaluate(() => window.api.settings.get())
  expect(initial.learnFromClosedBotChats).toBe(false)
  const disabledBot = requireRuntimeResult(
    await runtimeCall(orcaPage, 'bots.create', {
      name: 'Synthetic disabled close',
      agent: 'antigravity',
      takingOver: true
    }),
    isCreatedBot
  )
  const disabledSessionId = await openNewBotChat(orcaPage, disabledBot.bot.id)
  const disabledSoulPath = join(profile.userData, 'bots', disabledBot.bot.folder, 'SOUL.md')
  const disabledSoulBefore = readFileSync(disabledSoulPath, 'utf8')
  await closeSessionTab(orcaPage, disabledSessionId)
  await expect.poll(() => readFileSync(disabledSoulPath, 'utf8')).toBe(disabledSoulBefore)
  await runtimeCall(orcaPage, 'agentSession.close', { sessionId: disabledSessionId })

  await orcaPage.evaluate(() => {
    window.__store!.getState().openSettingsTarget({ pane: 'bots', repoId: null })
    window.__store!.getState().openSettingsPage()
  })
  const optIn = orcaPage.getByRole('switch', { name: 'Learn from closed bot chats' })
  await expect(optIn).toBeVisible()
  await optIn.click()
  await expect(optIn).toHaveAttribute('aria-checked', 'true')
  await expect
    .poll(async () => {
      const appSettings = await orcaPage.evaluate(() => window.api.settings.get())
      const runtime = requireRuntimeResult(
        await runtimeCall(orcaPage, 'settings.get'),
        isRuntimeSettings
      )
      return {
        app: appSettings.learnFromClosedBotChats,
        runtime: runtime.settings.learnFromClosedBotChats
      }
    })
    .toEqual({ app: true, runtime: true })

  const reviewBot = requireRuntimeResult(
    await runtimeCall(orcaPage, 'bots.create', {
      name: 'Synthetic owner close',
      agent: 'antigravity',
      takingOver: true
    }),
    isCreatedBot
  )
  const sourceSessionId = await openNewBotChat(orcaPage, reviewBot.bot.id)
  const botHome = join(profile.userData, 'bots', reviewBot.bot.folder)
  const soulPath = join(botHome, 'SOUL.md')
  const tracePath = join(test.info().outputDir, 'fake-provider-trace.jsonl')
  const composer = orcaPage.getByRole('textbox', { name: 'Ask anything, @ or /' })
  await composer.fill('Please remember: I prefer concise answers.')
  await composer.press('Enter')
  await expect(
    orcaPage.getByText('Synthetic provider received the owner message.', { exact: true })
  ).toBeVisible({ timeout: 30_000 })

  const reviewGate = join(test.info().outputDir, 'hold-review')
  writeFileSync(reviewGate, 'pending')
  await closeSessionTab(orcaPage, sourceSessionId)
  await expect
    .poll(() => readFileSync(tracePath, 'utf8').includes('"method":"review-held"'))
    .toBe(true)
  rmSync(reviewGate, { force: true })
  await expect
    .poll(() => readFileSync(soulPath, 'utf8'))
    .toContain('Owner prefers concise answers.')
  const soulAfterClose = readFileSync(soulPath, 'utf8')
  expect(soulAfterClose).toContain('# Synthetic owner close')

  await runtimeCall(orcaPage, 'agentSession.close', { sessionId: sourceSessionId })
  await expect.poll(() => readFileSync(soulPath, 'utf8')).toBe(soulAfterClose)

  await runtimeCall(orcaPage, 'bots.chats.open', {
    bot: reviewBot.bot.id,
    chatId: sourceSessionId,
    focus: true
  })
  await expect(orcaPage.getByRole('button', { name: /^Close tab / }).last()).toBeVisible()
  await composer.fill(
    'Correction: please use detailed answers instead of concise ones. Also always include one concrete example.'
  )
  await composer.press('Enter')
  await expect(
    orcaPage.getByText('Synthetic provider received the owner message.', { exact: true })
  ).toBeVisible({ timeout: 30_000 })
  await closeSessionTab(orcaPage, sourceSessionId)
  await expect
    .poll(() => readFileSync(soulPath, 'utf8'))
    .toContain('- Include one concrete example.')
  const soulAfterSecondClose = readFileSync(soulPath, 'utf8')
  expect(soulAfterSecondClose).toContain('- Owner prefers detailed answers.')
  expect(soulAfterSecondClose).not.toContain('- Owner prefers concise answers.')
  await runtimeCall(orcaPage, 'agentSession.close', { sessionId: sourceSessionId })
  await expect.poll(() => readFileSync(soulPath, 'utf8')).toBe(soulAfterSecondClose)

  const traceBeforeNextChat = readFileSync(tracePath, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line): unknown => JSON.parse(line))
    .filter(isRecord)
  expect(
    traceBeforeNextChat.filter(
      (entry) => entry.method === 'session/prompt-classification' && entry.review
    )
  ).toHaveLength(2)

  await openNewBotChat(orcaPage, reviewBot.bot.id)
  await expect(orcaPage.getByRole('button', { name: /^Close tab / }).last()).toBeVisible()
  await composer.fill('How should you reply?')
  await composer.press('Enter')
  await expect(
    orcaPage.getByText('I will use detailed answers and include one concrete example.', {
      exact: true
    })
  ).toBeVisible({
    timeout: 30_000
  })

  const trace = readFileSync(tracePath, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line): unknown => JSON.parse(line))
    .filter(isRecord)

  expect(
    trace.some(
      (entry) =>
        entry.method === 'session/prompt-classification' &&
        entry.review === true &&
        entry.ownerPreferenceSeen === true
    )
  ).toBe(true)
  expect(
    trace.some(
      (entry) =>
        entry.method === 'session/prompt-classification' &&
        entry.review === true &&
        entry.correctionPreferenceSeen === true &&
        entry.examplePreferenceSeen === true
    )
  ).toBe(true)
  expect(
    trace.some(
      (entry) =>
        entry.method === 'session/new-readback' &&
        typeof entry.cwd === 'string' &&
        entry.cwd.endsWith(`/bots/${reviewBot.bot.folder}`) &&
        entry.receivedOwnerRules === true
    )
  ).toBe(true)
})
