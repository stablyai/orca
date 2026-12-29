import { useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import {
  LAB_FROM_PANEL,
  LAB_TO_PANEL,
  type HubToPanel,
  type LabCommand,
  type LabSendRequest,
  type LabState,
  type PanelToHub
} from '../scenarios/lab-contract'
import { labOptions } from './lab-options'
import { recallPanel, rememberPanel } from './lab-panel-memory'

/** What the panel's switches say; carried over to the next chat. */
export type LabControls = Pick<
  LabState,
  'speed' | 'paused' | 'holdTurn' | 'autoFinish' | 'replyWith'
>

/** `running` is null while the chat has no agent process: before its first message, or after a crash. */
type LabSnapshot = {
  running: ReadonlyMap<string, LabState>
  controls: LabControls
  /** Chats being opened, including the first one, which opens by itself. */
  opening: number
}

let snapshot: LabSnapshot = {
  running: new Map(),
  opening: 0,
  controls: recallPanel().controls ?? {
    speed: labOptions.speed,
    paused: false,
    holdTurn: false,
    autoFinish: true,
    replyWith: 'short-reply'
  }
}
const listeners = new Set<() => void>()
let onSend: (request: LabSendRequest) => void = () => {}

function update(next: Partial<LabSnapshot>): void {
  snapshot = { ...snapshot, ...next }
  listeners.forEach((listener) => listener())
}

function receive(message: HubToPanel): void {
  switch (message.type) {
    case 'state':
      update({ running: new Map(snapshot.running).set(message.state.chatId, message.state) })
      break
    case 'gone': {
      const running = new Map(snapshot.running)
      running.delete(message.chatId)
      update({ running })
      handOverControls(message.chatId)
      break
    }
    case 'send':
      onSend(message.request)
      break
    case 'problem':
      toast.error(`Chat lab: ${message.message}`)
  }
}

function tellHub(message: PanelToHub): void {
  import.meta.hot?.send(LAB_FROM_PANEL, message)
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function connectToHub(sendMessage: (request: LabSendRequest) => void): void {
  onSend = sendMessage
  import.meta.hot?.on(LAB_TO_PANEL, receive)
  tellHub({ type: 'hello' })
}

export function commandChat(chatId: string, command: LabCommand): void {
  tellHub({ type: 'command', chatId, command })
}

export function isAgentRunning(chatId: string): boolean {
  return snapshot.running.has(chatId)
}

function controlCommands(controls: Partial<LabControls>): LabCommand[] {
  const { speed, paused, holdTurn, autoFinish, replyWith } = controls
  return [
    ...(speed === undefined ? [] : [{ kind: 'speed', speed } as const]),
    ...(paused === undefined ? [] : [{ kind: 'pause', paused } as const]),
    ...(holdTurn === undefined ? [] : [{ kind: 'hold-turn', on: holdTurn } as const]),
    ...(autoFinish === undefined ? [] : [{ kind: 'auto-finish', on: autoFinish } as const]),
    ...(replyWith === undefined ? [] : [{ kind: 'reply-with', actionId: replyWith } as const])
  ]
}

export function setControls(chatId: string | null, controls: Partial<LabControls>): void {
  update({ controls: { ...snapshot.controls, ...controls } })
  rememberPanel({ controls: snapshot.controls })
  if (chatId) {
    controlCommands(controls).forEach((command) => commandChat(chatId, command))
  }
}

/** The hub keeps these for the chat's next agent process, so it starts with the panel's switches. */
export function handOverControls(chatId: string): void {
  controlCommands(snapshot.controls).forEach((command) => commandChat(chatId, command))
}

export async function whileOpening(open: () => Promise<void>): Promise<void> {
  update({ opening: snapshot.opening + 1 })
  try {
    await open()
  } finally {
    update({ opening: snapshot.opening - 1 })
  }
}

export function useIsOpening(): boolean {
  return useSyncExternalStore(subscribe, () => snapshot.opening > 0)
}

export function useLabControls(): LabControls {
  return useSyncExternalStore(subscribe, () => snapshot.controls)
}

export function useRunningAgent(chatId: string | null): LabState | null {
  return useSyncExternalStore(subscribe, () =>
    chatId ? (snapshot.running.get(chatId) ?? null) : null
  )
}
