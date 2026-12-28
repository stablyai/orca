import path from 'node:path'
import { expect } from '@stablyai/playwright-test'
import {
  attachRepoAndOpenTerminal,
  createRestartSession
} from '../desktop/electron-fixtures/orca-restart'
import { waitForActiveWorktree, waitForSessionReady } from '../desktop/renderer-probes/store'
import { cleanupTestRepository } from '../global-teardown'
import { createSeededTestRepo } from '../workspaces/repository-fixtures/seeded-test-repo'
import {
  demoChat,
  openDemoChat,
  stopStubAgents,
  test,
  type CodexDemoChat,
  type DemoModel
} from './codex-demo-chat'

const NAMES: Record<string, string> = { low: 'Low', medium: 'Med', persistent: 'Persistent' }

/** Picks Persistent on the model that has it, runs one message on it, and opens the picker. */
async function pickPersistent({ closePicker, picker, pickLevel, send, switchTo }: CodexDemoChat) {
  await picker.click()
  await switchTo('demo-seven')
  await pickLevel('persistent')
  await closePicker()
  expect(await send()).toEqual({ model: 'demo-seven', effort: 'persistent' })
  await picker.click()
}

async function expectPersistent({ closePicker, picker, send }: CodexDemoChat) {
  await expect(picker).toHaveAccessibleName(/demo-seven.*\bPersistent\b/)
  await closePicker()
  expect(await send()).toEqual({ model: 'demo-seven', effort: 'persistent' })
  await expect(picker).toHaveAccessibleName(/demo-seven.*\bPersistent\b/)
}

test('A level survives a switch to a model without it and back', async ({ codexChat }) => {
  await pickPersistent(codexChat)
  await codexChat.switchTo('demo-six', 'low')
  await codexChat.switchTo('demo-seven', 'persistent')
  await expectPersistent(codexChat)
})

test('A level survives a stop at a third model', async ({ codexChat }) => {
  await pickPersistent(codexChat)
  await codexChat.switchTo('demo-six', 'low')
  await codexChat.switchTo('demo-four', 'medium')
  await codexChat.switchTo('demo-seven', 'persistent')
  await expectPersistent(codexChat)
})

test('A new chat runs the level shown when the model lacks the picked one', async ({
  codexChat: { closePicker, picker, pickLevel, send, switchTo }
}) => {
  await picker.click()
  await switchTo('demo-seven')
  await pickLevel('persistent')
  await switchTo('demo-six', 'low')
  await closePicker()
  await expect(picker).toHaveAccessibleName(/demo-six.*\bLow\b/)
  expect(await send()).toEqual({ model: 'demo-six', effort: 'low' })
})

test('A new chat with no picked level runs the default shown, not the settings level', async ({
  codexChat: { closePicker, picker, send, switchTo }
}) => {
  await picker.click()
  await switchTo('demo-six', 'low')
  await closePicker()
  await expect(picker).toHaveAccessibleName(/demo-six.*\bLow\b/)
  expect(await send()).toEqual({ model: 'demo-six', effort: 'low' })
})

test('A model click moves the slider once at most, straight to the final level', async ({
  codexChat
}) => {
  await pickPersistent(codexChat)
  const switches: [DemoModel, string][] = [
    ['demo-six', 'low'],
    ['demo-four', 'medium'],
    ['demo-seven', 'persistent']
  ]
  for (const [model, level] of switches) {
    const stop = await codexChat.watch()
    await codexChat.switchTo(model, level)
    await expect(codexChat.picker).toHaveAccessibleName(
      new RegExp(`${model}.*\\b${NAMES[level]}\\b`)
    )
    const states = await stop()
    const seen = `${model}: ${JSON.stringify(states)}`
    const moves = (key: 'level' | 'thumb') =>
      states.filter((state, index) => index > 0 && state[key] !== states[index - 1]![key]).length
    expect.soft(states.length, `saw the switch to ${seen}`).toBeGreaterThan(1)
    expect.soft(moves('level'), `level changes on ${seen}`).toBeLessThanOrEqual(1)
    expect.soft(moves('thumb'), `thumb moves on ${seen}`).toBeLessThanOrEqual(1)
    for (const state of states.filter(({ button }) => button.includes(model))) {
      expect.soft(state.level, `level beside the new name on ${seen}`).toBe(level)
      expect.soft(state.button, `button on ${seen}`).toContain(NAMES[level])
    }
  }
})

test('A level survives a message on another model and an app restart', async ({
  stubDir
}, testInfo) => {
  // Launches the app twice.
  test.setTimeout(180_000)
  const repoPath = createSeededTestRepo({ publishPath: false })
  const pathKey = Object.keys(process.env).find((key) => key.toLowerCase() === 'path') ?? 'PATH'
  const session = createRestartSession(testInfo, {
    [pathKey]: `${stubDir}${path.delimiter}${process.env[pathKey] ?? ''}`
  })
  let app: Awaited<ReturnType<typeof session.launch>>['app'] | undefined
  try {
    const first = await session.launch()
    app = first.app
    await waitForSessionReady(first.page)
    await attachRepoAndOpenTerminal(first.page, repoPath)
    await waitForActiveWorktree(first.page)
    const before = await openDemoChat(first.page, stubDir)
    await pickPersistent(before)
    await before.switchTo('demo-six', 'low')
    await before.closePicker()
    expect(await before.send()).toEqual({ model: 'demo-six', effort: 'low' })
    await session.close(first.app)
    app = undefined
    stopStubAgents(stubDir)

    const second = await session.launch()
    app = second.app
    await waitForSessionReady(second.page)
    await waitForActiveWorktree(second.page)
    const after = demoChat(second.page, stubDir)
    await expect(after.picker).toHaveAccessibleName(/demo-six.*\bLow\b/, { timeout: 30_000 })
    await after.picker.click()
    await after.switchTo('demo-seven', 'persistent')
    await expectPersistent(after)
  } finally {
    await session.dispose(app)
    cleanupTestRepository(repoPath)
  }
})
