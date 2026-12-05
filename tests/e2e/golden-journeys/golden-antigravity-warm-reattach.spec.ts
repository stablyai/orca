import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test, type ElectronApplication, type Page } from '@stablyai/playwright-test'
import { structuredAgentSessionCreateParams } from '../../../src/shared/agent-session/lifecycle/operations/structured-agent-session-create'
import { createStructuredAgentSessionOperationId } from '../../../src/shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { structuredAgentSessionMessageSendMutation } from '../../../src/shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  attachRepoAndOpenTerminal,
  createRestartSession,
  readRestartRendererState
} from '../desktop/electron-fixtures/orca-restart'

type StubLogEntry = {
  pid: number
  event: string
  args?: string[]
  method?: string
  sessionId?: string
  tag?: string
  part?: number
}

type HistorySnapshot = {
  fence: number | null
  itemIds: string[]
  assistantTexts: string[]
  isWorking: boolean
}

const stubDir = path.join(process.cwd(), 'tests', 'e2e', 'fixtures', 'golden-antigravity-stub-acp')

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseStubLogLine(line: string): StubLogEntry | null {
  const parsed: unknown = JSON.parse(line)
  if (!isRecord(parsed) || typeof parsed.pid !== 'number' || typeof parsed.event !== 'string') {
    return null
  }
  return {
    pid: parsed.pid,
    event: parsed.event,
    args: Array.isArray(parsed.args)
      ? parsed.args.filter((item): item is string => typeof item === 'string')
      : undefined,
    method: typeof parsed.method === 'string' ? parsed.method : undefined,
    sessionId: typeof parsed.sessionId === 'string' ? parsed.sessionId : undefined,
    tag: typeof parsed.tag === 'string' ? parsed.tag : undefined,
    part: typeof parsed.part === 'number' ? parsed.part : undefined
  }
}

function readStubLog(logPath: string): StubLogEntry[] {
  if (!existsSync(logPath)) {
    return []
  }
  return readFileSync(logPath, 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map(parseStubLogLine)
    .filter((entry): entry is StubLogEntry => entry !== null)
}

function createBumpedVersionAppDir(version: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'orca-e2e-updated-app-'))
  const root = process.cwd()
  const parsed: unknown = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'))
  const pkg = isRecord(parsed) ? parsed : {}
  writeFileSync(
    path.join(dir, 'package.json'),
    `${JSON.stringify({ ...pkg, version, main: './out/main/index.js' }, null, 2)}\n`
  )
  for (const name of ['out', 'node_modules', 'resources']) {
    const src = path.join(root, name)
    if (existsSync(src)) {
      symlinkSync(src, path.join(dir, name), 'dir')
    }
  }
  return dir
}

async function createAntigravityChat(page: Page, worktreeId: string): Promise<string> {
  const sessionId = randomUUID()
  const params = structuredAgentSessionCreateParams({
    sessionId,
    worktree: `id:${worktreeId}`,
    agent: 'antigravity',
    randomUuid: randomUUID
  })
  const response = await page.evaluate(async (rpcParams) => {
    return window.api.runtime.call({ method: 'agentSession.create', params: rpcParams })
  }, params)
  if (!response.ok) {
    throw new Error(`agentSession.create failed: ${JSON.stringify(response)}`)
  }
  return sessionId
}

async function sendPrompt(
  page: Page,
  sessionId: string,
  text: string,
  expectedRuntimeFence: number | null
): Promise<void> {
  const params = structuredAgentSessionMessageSendMutation({
    sessionId,
    clientOperationId: createStructuredAgentSessionOperationId(randomUUID),
    expectedRuntimeFence,
    body: {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text }]
    }
  })
  const response = await page.evaluate(async (rpcParams) => {
    return window.api.runtime.call({ method: 'agentSession.send', params: rpcParams })
  }, params)
  if (
    !response.ok ||
    (typeof response.result === 'object' &&
      response.result !== null &&
      'ok' in response.result &&
      response.result.ok === false)
  ) {
    throw new Error(`agentSession.send failed: ${JSON.stringify(response)}`)
  }
}

async function readHistory(page: Page, sessionId: string): Promise<HistorySnapshot | null> {
  return readRestartRendererState(async () => {
    return page.evaluate(async (sid) => {
      const response = await window.api.runtime.call({
        method: 'agentSession.history',
        params: { sessionId: sid, direction: 'tail', limit: 200 }
      })
      if (!response.ok || typeof response.result !== 'object' || response.result === null) {
        return null
      }
      const pageData = 'page' in response.result ? response.result.page : null
      if (
        typeof pageData !== 'object' ||
        pageData === null ||
        !('items' in pageData) ||
        !Array.isArray(pageData.items)
      ) {
        return null
      }
      const itemIds: string[] = []
      const assistantTexts: string[] = []
      let hasRunningTurn = false
      for (const rawItem of pageData.items) {
        if (typeof rawItem !== 'object' || rawItem === null || !('itemId' in rawItem)) {
          continue
        }
        if (typeof rawItem.itemId === 'string') {
          itemIds.push(rawItem.itemId)
        }
        const body = 'body' in rawItem ? rawItem.body : null
        if (
          typeof body === 'object' &&
          body !== null &&
          'kind' in body &&
          body.kind === 'turn' &&
          'state' in body &&
          body.state === 'running'
        ) {
          hasRunningTurn = true
        }
        if (
          typeof body === 'object' &&
          body !== null &&
          'kind' in body &&
          body.kind === 'message' &&
          'role' in body &&
          body.role === 'assistant' &&
          'blocks' in body &&
          Array.isArray(body.blocks)
        ) {
          const text = body.blocks
            .map((b: unknown) =>
              typeof b === 'object' &&
              b !== null &&
              'type' in b &&
              b.type === 'text' &&
              'text' in b &&
              typeof b.text === 'string'
                ? b.text
                : ''
            )
            .join('')
          assistantTexts.push(text)
        }
      }
      const workingFlag = 'working' in pageData && pageData.working === true
      const isWorking = workingFlag || hasRunningTurn
      const fence =
        'fence' in pageData && typeof pageData.fence === 'number' ? pageData.fence : null
      return {
        fence,
        itemIds,
        assistantTexts,
        isWorking
      }
    }, sessionId)
  })
}

test.describe('Antigravity warm reattach golden journey', () => {
  test.skip(
    process.platform === 'win32',
    'Windows Antigravity shared servers cold-resume by design'
  )

  test('two mid-turn Antigravity chats survive restart and update on one process', async () => {
    const testInfo = test.info()
    // Three Electron launches (initial, restart, app-update) plus two gated ACP turns.
    test.setTimeout(180_000)

    chmodSync(path.join(stubDir, 'agy'), 0o755)
    const runDir = mkdtempSync(path.join(os.tmpdir(), 'orca-e2e-agy-warm-'))
    const repoPath = path.join(runDir, 'repo')
    mkdirSync(repoPath, { recursive: true })
    execFileSync('git', ['init', '-b', 'main'], { cwd: repoPath })
    execFileSync('git', ['config', 'user.email', 'e2e@orca.local'], { cwd: repoPath })
    execFileSync('git', ['config', 'user.name', 'Orca E2E'], { cwd: repoPath })
    writeFileSync(path.join(repoPath, 'README.md'), 'seed\n')
    execFileSync('git', ['add', 'README.md'], { cwd: repoPath })
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repoPath })
    const logPath = path.join(runDir, 'stub.jsonl')
    const gateDir = path.join(runDir, 'gates')
    mkdirSync(gateDir, { recursive: true })
    const updatedAppDir = createBumpedVersionAppDir('9.9.9-e2e')

    const pathKey = Object.keys(process.env).find((k) => k.toLowerCase() === 'path') ?? 'PATH'
    const session = createRestartSession(testInfo, {
      ORCA_BACKGROUND_LAUNCH: '1',
      [pathKey]: [stubDir, process.env[pathKey] ?? ''].filter(Boolean).join(path.delimiter),
      ORCA_E2E_AGY_STUB_LOG: logPath,
      ORCA_E2E_AGY_STUB_GATE_DIR: gateDir
    })

    let currentApp: ElectronApplication | undefined
    try {
      // Phase 1: Initial launch, start two mid-stream turns on one shared agy process, quit mid-stream, relaunch.
      const launch1 = await session.launch()
      currentApp = launch1.app
      const worktreeId = await attachRepoAndOpenTerminal(launch1.page, repoPath)
      const chat1 = await createAntigravityChat(launch1.page, worktreeId)
      const chat2 = await createAntigravityChat(launch1.page, worktreeId)
      const [init1, init2] = await Promise.all([
        readHistory(launch1.page, chat1),
        readHistory(launch1.page, chat2)
      ])

      await sendPrompt(launch1.page, chat1, 'phase:restart tag:r1-c1', init1?.fence ?? null)
      await sendPrompt(launch1.page, chat2, 'phase:restart tag:r1-c2', init2?.fence ?? null)

      await expect
        .poll(
          async () => {
            const [h1, h2] = await Promise.all([
              readHistory(launch1.page, chat1),
              readHistory(launch1.page, chat2)
            ])
            return Boolean(
              h1?.assistantTexts.some((t) => t.includes('part-1:r1-c1')) &&
              h2?.assistantTexts.some((t) => t.includes('part-1:r1-c2'))
            )
          },
          { timeout: 30_000 }
        )
        .toBe(true)

      const isSharedChatSpawn = (e: StubLogEntry) =>
        e.event === 'spawn' && !(e.args ?? []).includes('--gemini-dir')
      const spawnsBeforeRestart = readStubLog(logPath).filter(isSharedChatSpawn)
      expect(spawnsBeforeRestart).toHaveLength(1)
      const sharedPid = spawnsBeforeRestart[0]!.pid

      // Quit Orca mid-turn, let stub emit part-2 while detached, then relaunch.
      await session.close(launch1.app)
      currentApp = undefined
      writeFileSync(path.join(gateDir, 'restart-mid'), '1')
      await expect
        .poll(
          () => readStubLog(logPath).filter((e) => e.event === 'chunk' && e.part === 2).length,
          { timeout: 15_000 }
        )
        .toBe(2)

      const launch2 = await session.launch()
      currentApp = launch2.app
      writeFileSync(path.join(gateDir, 'restart-finish'), '1')

      await expect
        .poll(
          async () => {
            const [h1, h2] = await Promise.all([
              readHistory(launch2.page, chat1),
              readHistory(launch2.page, chat2)
            ])
            return Boolean(
              h1 &&
              !h1.isWorking &&
              h1.assistantTexts.some(
                (t) =>
                  t.includes('part-1:r1-c1') &&
                  t.includes('part-2:r1-c1') &&
                  t.includes('part-3:r1-c1')
              ) &&
              h2 &&
              !h2.isWorking &&
              h2.assistantTexts.some(
                (t) =>
                  t.includes('part-1:r1-c2') &&
                  t.includes('part-2:r1-c2') &&
                  t.includes('part-3:r1-c2')
              )
            )
          },
          { timeout: 45_000 }
        )
        .toBe(true)

      const [afterRestart1, afterRestart2] = await Promise.all([
        readHistory(launch2.page, chat1),
        readHistory(launch2.page, chat2)
      ])
      expect(afterRestart1!.itemIds.length).toBeGreaterThanOrEqual(2)
      expect(new Set(afterRestart1!.itemIds).size).toBe(afterRestart1!.itemIds.length)
      expect(afterRestart1!.assistantTexts).toEqual(['part-1:r1-c1 part-2:r1-c1 part-3:r1-c1'])
      expect(afterRestart2!.itemIds.length).toBeGreaterThanOrEqual(2)
      expect(new Set(afterRestart2!.itemIds).size).toBe(afterRestart2!.itemIds.length)
      expect(afterRestart2!.assistantTexts).toEqual(['part-1:r1-c2 part-2:r1-c2 part-3:r1-c2'])

      const logAfterRestart = readStubLog(logPath)
      expect(logAfterRestart.filter(isSharedChatSpawn).map((e) => e.pid)).toEqual([sharedPid])
      expect(
        logAfterRestart.filter(
          (e) => e.event === 'rpc' && (e.method === 'session/load' || e.method === 'session/resume')
        )
      ).toEqual([])

      // Phase 2: Repeat mid-turn across an app update (bumped app version against the same daemon).
      await sendPrompt(launch2.page, chat1, 'phase:update tag:u1-c1', afterRestart1!.fence)
      await sendPrompt(launch2.page, chat2, 'phase:update tag:u1-c2', afterRestart2!.fence)

      await expect
        .poll(
          async () => {
            const [h1, h2] = await Promise.all([
              readHistory(launch2.page, chat1),
              readHistory(launch2.page, chat2)
            ])
            return Boolean(
              h1?.assistantTexts.some((t) => t.includes('part-1:u1-c1')) &&
              h2?.assistantTexts.some((t) => t.includes('part-1:u1-c2'))
            )
          },
          { timeout: 30_000 }
        )
        .toBe(true)

      await session.close(launch2.app)
      currentApp = undefined
      writeFileSync(path.join(gateDir, 'update-mid'), '1')
      await expect
        .poll(
          () =>
            readStubLog(logPath).filter(
              (e) => e.event === 'chunk' && e.part === 2 && e.tag?.startsWith('u1-')
            ).length,
          { timeout: 15_000 }
        )
        .toBe(2)

      const launch3 = await session.launch({
        appEntryPath: path.join(updatedAppDir, 'out', 'main', 'index.js')
      })
      currentApp = launch3.app
      const updatedVersion = await launch3.app.evaluate(({ app }) => app.getVersion())
      expect(updatedVersion).toBe('9.9.9-e2e')
      writeFileSync(path.join(gateDir, 'update-finish'), '1')

      await expect
        .poll(
          async () => {
            const [h1, h2] = await Promise.all([
              readHistory(launch3.page, chat1),
              readHistory(launch3.page, chat2)
            ])
            return Boolean(
              h1 &&
              !h1.isWorking &&
              h1.assistantTexts.some(
                (t) =>
                  t.includes('part-1:u1-c1') &&
                  t.includes('part-2:u1-c1') &&
                  t.includes('part-3:u1-c1')
              ) &&
              h2 &&
              !h2.isWorking &&
              h2.assistantTexts.some(
                (t) =>
                  t.includes('part-1:u1-c2') &&
                  t.includes('part-2:u1-c2') &&
                  t.includes('part-3:u1-c2')
              )
            )
          },
          { timeout: 45_000 }
        )
        .toBe(true)

      const [afterUpdate1, afterUpdate2] = await Promise.all([
        readHistory(launch3.page, chat1),
        readHistory(launch3.page, chat2)
      ])
      expect(afterUpdate1!.itemIds.length).toBeGreaterThanOrEqual(4)
      expect(new Set(afterUpdate1!.itemIds).size).toBe(afterUpdate1!.itemIds.length)
      expect(afterUpdate1!.assistantTexts).toEqual([
        'part-1:r1-c1 part-2:r1-c1 part-3:r1-c1',
        'part-1:u1-c1 part-2:u1-c1 part-3:u1-c1'
      ])
      expect(afterUpdate2!.itemIds.length).toBeGreaterThanOrEqual(4)
      expect(new Set(afterUpdate2!.itemIds).size).toBe(afterUpdate2!.itemIds.length)
      expect(afterUpdate2!.assistantTexts).toEqual([
        'part-1:r1-c2 part-2:r1-c2 part-3:r1-c2',
        'part-1:u1-c2 part-2:u1-c2 part-3:u1-c2'
      ])

      const finalLog = readStubLog(logPath)
      expect(finalLog.filter(isSharedChatSpawn).map((e) => e.pid)).toEqual([sharedPid])
      expect(
        finalLog.filter(
          (e) => e.event === 'rpc' && (e.method === 'session/load' || e.method === 'session/resume')
        )
      ).toEqual([])
    } finally {
      await session.dispose(currentApp)
      rmSync(runDir, { recursive: true, force: true })
      rmSync(updatedAppDir, { recursive: true, force: true })
    }
  })
})
