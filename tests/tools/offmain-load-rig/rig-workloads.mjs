// Workloads driven through the hidden renderer: a focused `cat` terminal, background output storms, streaming chats, a browser page.
import fs from 'node:fs'
import path from 'node:path'
import { createChatBurst } from '../../../config/scripts/performance/fleet-gate/fleet-gate-launch-burst.mjs'

const rigDir = import.meta.dirname
const stormScript = path.join(rigDir, 'storm-output.mjs')
const chatStub = path.join(rigDir, 'streaming-claude-stub.cjs')
const echoScript = path.join(rigDir, 'echo-raw.mjs')

// Windows terminals get PowerShell explicitly: the default shell varies by machine (Git Bash, cmd), and so would quoting.
const windowsShell = process.platform === 'win32' ? 'powershell.exe' : undefined

/** A command line for the rig's terminal shell (PowerShell on Windows). */
function shellCommand(executable, args) {
  if (process.platform === 'win32') {
    return `& ${[executable, ...args].map((part) => `"${part}"`).join(' ')}`
  }
  return [executable, ...args].map((part) => `'${part.replaceAll("'", `'\\''`)}'`).join(' ')
}

/** An absolute `claude` override that runs the streaming stub; no model or real CLI is involved. */
export function writeChatStub(stubDir) {
  fs.mkdirSync(stubDir, { recursive: true })
  if (process.platform === 'win32') {
    const command = path.join(stubDir, 'claude.cmd')
    fs.writeFileSync(command, `@echo off\r\n"${process.execPath}" "${chatStub}" %*\r\n`)
    return command
  }
  const command = path.join(stubDir, 'claude')
  const quote = (value) => `'${value.replaceAll("'", `'\\''`)}'`
  fs.writeFileSync(command, `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(chatStub)} "$@"\n`)
  fs.chmodSync(command, 0o755)
  return command
}

export async function pointChatsAtStub(page, command) {
  await page.evaluate(async (stub) => {
    await window.__store.getState().updateSettings({
      nativeChatProviders: { claude: true, codex: true },
      agentCmdOverrides: { claude: stub }
    })
  }, command)
}

async function rigWorktrees(page) {
  return page.evaluate(async () => {
    const list = await window.api.runtime.call({ method: 'worktree.list', params: { limit: 5000 } })
    return list.result.worktrees
      .filter((worktree) => /\/wt\/wt-\d{4}$/.test(worktree.path))
      .sort((a, b) => (a.path < b.path ? -1 : 1))
      .map((worktree) => ({ id: worktree.id, path: worktree.path }))
  })
}

/** Opens a terminal tab in the first rig workspace, makes it the focused pane, and runs `cat` in it. */
export async function setupFocusedCat(page) {
  const [focus] = await rigWorktrees(page)
  const ptyId = await page.evaluate(
    async ({ worktreeId, shell }) => {
      const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
      const store = window.__store
      store.getState().setActiveView?.('terminal')
      store.getState().setActiveWorktree(worktreeId)
      await sleep(500)
      const tab = store.getState().createTab(worktreeId, undefined, shell)
      store.getState().setActiveTab?.(tab.id)
      const started = performance.now()
      let id = null
      while (!id && performance.now() - started < 60_000) {
        const manager = window.__paneManagers?.get(tab.id)
        const pane = manager?.getActivePane?.() ?? manager?.getPanes?.()?.[0] ?? null
        id = pane?.container?.dataset?.ptyId ?? null
        if (!id) {
          await sleep(50)
        }
      }
      return id
    },
    { worktreeId: focus.id, shell: windowsShell }
  )
  if (!ptyId) {
    throw new Error('focused terminal never bound a pty')
  }
  await reattachFocusedCat(page, ptyId)
  return { worktreeId: focus.id, ptyId }
}

/** Waits for the shell, then replaces it with `cat` so echoes come from the tty alone. */
export async function reattachFocusedCat(page, ptyId) {
  const command =
    process.platform === 'win32'
      ? `${shellCommand(process.execPath, [echoScript])}\r`
      : 'exec cat\r'
  await page.evaluate(
    async ({ id, command }) => {
      const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
      let seen = 0
      const off = window.api.pty.onData((payload) => {
        if (payload.id === id) {
          seen += payload.data.length
        }
      })
      const started = performance.now()
      while (seen === 0 && performance.now() - started < 20_000) {
        await sleep(100)
      }
      await sleep(1500)
      window.api.pty.write(id, command, 'driving')
      await sleep(1500)
      off()
    },
    { id: ptyId, command }
  )
}

/** Finds the restored focused pane's pty after a restart (the active tab of the focused workspace). */
export async function findActivePty(page) {
  return page.evaluate(async () => {
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
    const started = performance.now()
    while (performance.now() - started < 60_000) {
      const state = window.__store.getState()
      const tabId = state.activeTabId
      const manager = tabId ? window.__paneManagers?.get(tabId) : null
      const pane = manager?.getActivePane?.() ?? manager?.getPanes?.()?.[0] ?? null
      const id = pane?.container?.dataset?.ptyId ?? null
      if (id) {
        return id
      }
      await sleep(100)
    }
    return null
  })
}

/** Background terminals in other workspaces, each running the output storm for `seconds`. */
export async function startTerminalStorms(page, { count, offset, bytesPerSecond, seconds }) {
  const worktrees = (await rigWorktrees(page)).slice(offset, offset + count)
  const command = shellCommand(process.execPath, [
    stormScript,
    String(bytesPerSecond),
    String(seconds)
  ])
  return page.evaluate(
    async ({ ids, command, shell }) => {
      let ok = 0
      const errors = []
      for (const id of ids) {
        const response = await window.api.runtime.call({
          method: 'terminal.create',
          params: {
            worktree: `id:${id}`,
            command,
            clientMutationId: crypto.randomUUID(),
            ...(shell ? { shell } : {})
          }
        })
        if (response.ok) {
          ok += 1
        } else {
          errors.push(JSON.stringify(response.error).slice(0, 200))
        }
      }
      return { requested: ids.length, ok, errors }
    },
    { ids: worktrees.map((worktree) => worktree.id), command, shell: windowsShell }
  )
}

/** Native chats on the streaming stub, each streaming for `seconds`. */
export async function startChatStorms(page, { count, offset, seconds }) {
  return createChatBurst(page, count, offset, `storm:${seconds} keep streaming`)
}

/** A browser tab on a real page, split beside the focused terminal so it is live and visible. */
export async function openBrowserBeside(page, { worktreeId, url }) {
  return page.evaluate(
    async ({ worktreeId, url }) => {
      const state = window.__store.getState()
      const groupId =
        state.activeGroupIdByWorktree?.[worktreeId] ??
        state.groupsByWorktree?.[worktreeId]?.[0]?.id ??
        null
      const tab = state.createBrowserTab(worktreeId, url, {
        ...(groupId
          ? { split: { sourceGroupId: groupId, splitDirection: 'right', activate: false } }
          : {}),
        activate: false
      })
      return { tabId: tab?.id ?? null, groupId }
    },
    { worktreeId, url }
  )
}

/**
 * Types one key at a time into the focused pane through the same IPC the terminal uses, and times each echo
 * as the renderer receives it. A return every 40 keys keeps the tty line short.
 */
export async function typeIntoFocused(page, { ptyId, durationMs, gapMs = 100 }) {
  return page.evaluate(
    async ({ ptyId, durationMs, gapMs }) => {
      const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
      const now = () => performance.timeOrigin + performance.now()
      const letters = 'abcdefghijklmnopqrstuvwxyz'
      let pending = null
      const off = window.api.pty.onData((payload) => {
        if (payload.id === ptyId && pending && payload.data.includes(pending.ch)) {
          const done = pending
          pending = null
          done.resolve(now())
        }
      })
      const samples = []
      const endAt = performance.now() + durationMs
      let index = 0
      while (performance.now() < endAt) {
        const ch = letters[index % letters.length]
        const echoed = new Promise((resolve) => {
          pending = { ch, resolve }
        })
        const sentAt = now()
        window.api.pty.noteUserInput?.()
        window.api.pty.write(ptyId, ch, 'driving')
        const echoAt = await Promise.race([echoed, sleep(3000).then(() => null)])
        pending = null
        samples.push({ i: index, ch, sentAt, echoAt, ms: echoAt === null ? null : echoAt - sentAt })
        index += 1
        if (index % 40 === 0) {
          window.api.pty.write(ptyId, '\r', 'driving')
          await sleep(250)
        }
        await sleep(gapMs * (0.5 + Math.random()))
      }
      off()
      return samples
    },
    { ptyId, durationMs, gapMs }
  )
}

/** Creates plain shell terminals one at a time and times each terminal.create call (the Windows stall). */
export async function timeTerminalCreates(page, { count, offset }) {
  const worktrees = (await rigWorktrees(page)).slice(offset, offset + count)
  return page.evaluate(
    async ({ ids, shell }) => {
      const calls = []
      for (const id of ids) {
        const started = performance.now()
        const response = await window.api.runtime.call({
          method: 'terminal.create',
          params: {
            worktree: `id:${id}`,
            clientMutationId: crypto.randomUUID(),
            ...(shell ? { shell } : {})
          }
        })
        calls.push({ ms: performance.now() - started, ok: Boolean(response.ok) })
      }
      return calls
    },
    { ids: worktrees.map((worktree) => worktree.id), shell: windowsShell }
  )
}
