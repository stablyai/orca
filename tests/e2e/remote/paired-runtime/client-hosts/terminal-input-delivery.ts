import type { ElectronApplication, Page } from '@stablyai/playwright-test'
import {
  TerminalStreamOpcode,
  decodeTerminalStreamFrame,
  decodeTerminalStreamJson,
  decodeTerminalStreamText
} from '../../../../../src/shared/terminal/stream/terminal-stream-protocol'
import { readActivePaneConnection } from '../../../terminal/input/active-pane-connection'

type RecordedFrame = { subscriptionId: string; base64: string }
type FrameLogGlobal = typeof globalThis & { __e2eTerminalFrames?: RecordedFrame[] }

/** Records the client's terminal subscribe, input and input-ack frames. Install before the server is reachable. */
export async function recordTerminalInputFrames(app: ElectronApplication): Promise<void> {
  await app.evaluate(
    ({ BrowserWindow, ipcMain }, opcodes) => {
      const target: FrameLogGlobal = globalThis
      const frames: RecordedFrame[] = (target.__e2eTerminalFrames = [])
      const record = (message: { subscriptionId?: unknown; bytes?: unknown }): void => {
        const { subscriptionId, bytes } = message
        // Byte 2 of the frame header is the opcode.
        if (bytes instanceof Uint8Array && opcodes.includes(bytes[2])) {
          frames.push({
            subscriptionId: String(subscriptionId),
            base64: Buffer.from(bytes).toString('base64')
          })
        }
      }
      ipcMain.on('runtimeEnvironments:subscriptionBinary', (_event, message) => record(message))
      for (const { webContents } of BrowserWindow.getAllWindows()) {
        const send = webContents.send.bind(webContents)
        webContents.send = (channel, ...args) => {
          if (channel === 'runtimeEnvironments:subscriptionEvent') {
            record(args[0])
          }
          send(channel, ...args)
        }
      }
    },
    [TerminalStreamOpcode.Subscribe, TerminalStreamOpcode.Input, TerminalStreamOpcode.InputAck]
  )
}

/** Says how far typed text got: the pane, its connection, the wire, and the server's ack per terminal. */
export async function describeInputDelivery(
  app: ElectronApplication,
  page: Page,
  text: string
): Promise<string> {
  const pane = await readActivePaneConnection(page)
  const recorded = await app.evaluate(() => {
    const target: FrameLogGlobal = globalThis
    return target.__e2eTerminalFrames ?? []
  })
  const terminals = new Map<string, string>()
  const sent: { terminal: string; seq: number; text: string }[] = []
  const ackedSeq = new Map<string, number>()
  for (const { subscriptionId, base64 } of recorded) {
    const frame = decodeTerminalStreamFrame(Buffer.from(base64, 'base64'))
    if (!frame) {
      continue
    }
    const terminal = terminals.get(`${subscriptionId}:${frame.streamId}`) ?? 'unknown terminal'
    if (frame.opcode === TerminalStreamOpcode.Subscribe) {
      const request = decodeTerminalStreamJson<{ streamId: number; terminal: string }>(
        frame.payload
      )
      if (request) {
        terminals.set(`${subscriptionId}:${request.streamId}`, request.terminal)
      }
    } else if (frame.opcode === TerminalStreamOpcode.Input) {
      sent.push({ terminal, seq: frame.seq, text: decodeTerminalStreamText(frame.payload) })
    } else {
      ackedSeq.set(terminal, Math.max(ackedSeq.get(terminal) ?? 0, frame.seq))
    }
  }
  const sentText = sent.find((frame) => frame.text.includes(text))
  const verdict = (): string => {
    if (sentText) {
      return (ackedSeq.get(sentText.terminal) ?? 0) >= sentText.seq
        ? `the server received it for ${sentText.terminal}`
        : `sent to ${sentText.terminal}, but the server never acknowledged it`
    }
    if (!pane?.paneInput.includes(text)) {
      return 'the pane never got it'
    }
    if (pane.holdingInput) {
      return 'the pane got it and is still holding it'
    }
    return pane.undeliveredInput
      ? 'the pane got it and has not sent it'
      : 'the pane got it and dropped it'
  }
  const facts = { pane, sent, ackedSeq: Object.fromEntries(ackedSeq) }
  return `Where the text went: ${verdict()}\n${JSON.stringify(facts, null, 2)}`
}
