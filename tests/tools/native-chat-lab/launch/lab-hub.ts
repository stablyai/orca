import { mkdirSync, rmSync } from 'node:fs'
import { createServer, type Socket } from 'node:net'
import path from 'node:path'
import { createInterface } from 'node:readline'
import type { ViteDevServer } from 'vite'
import {
  LAB_FROM_PANEL,
  LAB_TO_PANEL,
  type AgentToHub,
  type HubToAgent,
  type HubToPanel,
  type LabCommand,
  type LabState,
  type PanelToHub
} from '../scenarios/lab-contract.ts'

export type LabHub = { serve: (server: ViteDevServer) => void }

/** Relays between the panel and the simulated agents. Outlives any one Vite server. */
export function createLabHub(socketPath: string, reportError: (message: string) => void): LabHub {
  const states = new Map<string, LabState>()
  const sockets = new Map<string, Socket>()
  /** Commands for chats whose agent has not started yet. */
  const waiting = new Map<string, LabCommand[]>()
  let toPanel: (message: HubToPanel) => void = () => {}
  const toAgent = (socket: Socket, message: HubToAgent): void => {
    socket.write(`${JSON.stringify(message)}\n`)
  }

  const agents = createServer((socket) => {
    const chats = new Set<string>()
    const lines = createInterface({ input: socket })
    // readline also emits socket errors if a short-lived Windows probe exits before 'ready'.
    lines.on('error', () => socket.destroy())
    lines.on('line', (line) => {
      // Only lab agents know this socket, and they write this type.
      const message: AgentToHub = JSON.parse(line)
      if (message.type === 'state') {
        const { chatId } = message.state
        states.set(chatId, message.state)
        if (!chats.has(chatId)) {
          chats.add(chatId)
          sockets.set(chatId, socket)
          waiting.get(chatId)?.forEach((command) => toAgent(socket, { type: 'command', command }))
          waiting.delete(chatId)
          toAgent(socket, { type: 'ready' })
        }
      }
      toPanel(message)
    })
    socket.on('error', () => {})
    socket.on('close', () => {
      for (const chatId of chats) {
        if (sockets.get(chatId) === socket) {
          sockets.delete(chatId)
          states.delete(chatId)
          toPanel({ type: 'gone', chatId })
        }
      }
    })
  })
  if (process.platform !== 'win32') {
    mkdirSync(path.dirname(socketPath), { recursive: true })
    rmSync(socketPath, { force: true })
  }
  agents.on('error', (error) => reportError(`[chat-lab] ${error.message}`))
  agents.listen(socketPath)
  agents.unref()

  return {
    serve: (server) => {
      toPanel = (message) => server.ws.send(LAB_TO_PANEL, message)
      server.ws.on(LAB_FROM_PANEL, (message: PanelToHub) => {
        if (message.type === 'hello') {
          states.forEach((state) => toPanel({ type: 'state', state }))
          return
        }
        const { chatId, command } = message
        const socket = sockets.get(chatId)
        if (socket) {
          toAgent(socket, { type: 'command', command })
        } else {
          waiting.set(chatId, [...(waiting.get(chatId) ?? []), command])
        }
      })
    }
  }
}
