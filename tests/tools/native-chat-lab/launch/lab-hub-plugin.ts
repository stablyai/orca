import { mkdirSync, rmSync } from 'node:fs'
import { createServer, type Socket } from 'node:net'
import path from 'node:path'
import { createInterface } from 'node:readline'
import type { Plugin } from 'vite'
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
import { pollLoadedModules } from './changed-module-poll.ts'
import type { LabLaunch } from './lab-config.ts'

const PANEL_ENTRY = path.resolve('tests/tools/native-chat-lab/panel/lab-panel-entry.tsx')

/**
 * Adds the lab panel to the dev renderer and relays between it and the simulated agents.
 * Agents connect over a local socket; the panel uses Vite's own HMR connection.
 */
export function createLabHubPlugin(launch: LabLaunch): Plugin {
  return {
    name: 'orca-native-chat-lab',
    apply: 'serve',
    enforce: 'pre',
    transform(code, id) {
      // Tailwind only scans the renderer; the panel's classes live here.
      return id.split('?')[0]?.endsWith('/assets/renderer.css')
        ? `${code}\n@source '${path.dirname(PANEL_ENTRY).replaceAll('\\', '/')}';\n`
        : undefined
    },
    transformIndexHtml: {
      order: 'pre',
      handler(_html, context) {
        if (!context.filename.replaceAll('\\', '/').endsWith('/renderer/index.html')) {
          return []
        }
        return [
          {
            tag: 'script',
            injectTo: 'head-prepend',
            children: `window.__chatLab = ${JSON.stringify(launch.options).replaceAll('<', '\\u003c')}`
          },
          {
            tag: 'script',
            injectTo: 'body',
            attrs: {
              type: 'module',
              src: `/@fs/${PANEL_ENTRY.replaceAll('\\', '/').replace(/^\//, '')}`
            }
          }
        ]
      }
    },
    configureServer(server) {
      pollLoadedModules(server)
      const states = new Map<string, LabState>()
      const sockets = new Map<string, Socket>()
      /** Commands for chats whose agent has not started yet. */
      const waiting = new Map<string, LabCommand[]>()
      const toPanel = (message: HubToPanel): void => server.ws.send(LAB_TO_PANEL, message)
      const toAgent = (socket: Socket, message: HubToAgent): void => {
        socket.write(`${JSON.stringify(message)}\n`)
      }

      const agents = createServer((socket) => {
        const chats = new Set<string>()
        createInterface({ input: socket }).on('line', (line) => {
          // Only lab agents know this socket, and they write this type.
          const message: AgentToHub = JSON.parse(line)
          if (message.type === 'state') {
            const { chatId } = message.state
            states.set(chatId, message.state)
            if (!chats.has(chatId)) {
              chats.add(chatId)
              sockets.set(chatId, socket)
              waiting
                .get(chatId)
                ?.forEach((command) => toAgent(socket, { type: 'command', command }))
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
        mkdirSync(path.dirname(launch.socketPath), { recursive: true })
        rmSync(launch.socketPath, { force: true })
      }
      agents.on('error', (error) => server.config.logger.error(`[chat-lab] ${error.message}`))
      agents.listen(launch.socketPath)
      server.httpServer?.once('close', () => agents.close())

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
