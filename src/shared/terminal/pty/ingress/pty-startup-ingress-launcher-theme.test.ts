import { afterEach, expect, it } from 'vitest'
import { DaemonPtyConnectionLifecycle } from '../../../../main/daemon/providers/adapter/daemon-pty-connection-lifecycle'
import { getStartupTerminalIngressIntent } from '../../../../main/pty/host-env/terminal-startup-color-query-replies'
import {
  _resetTerminalViewAttributesForTest,
  admitPairedCreateColors,
  forgetDeviceTheme,
  getTerminalViewerColors,
  setDeviceTheme,
  setPairedViewerColors
} from '../../../../main/runtime/terminal/view/terminal-view-attribute-store'
import {
  terminalViewColorQueryReplyColors,
  type TerminalViewAttributes,
  type TerminalViewRgb
} from '../../protocol/queries/terminal-view-attributes'
import { applyPtyOwnerDeviceThemes, getPtyOwnerDeviceThemes } from './pty-owner-color-query-colors'
import { PtyStartupIngress } from './pty-startup-ingress'

const BLACK: TerminalViewRgb = [0, 0, 0]
const WHITE: TerminalViewRgb = [255, 255, 255]
const theme = (dark: boolean, cursor: TerminalViewRgb): TerminalViewAttributes => ({
  foreground: dark ? WHITE : BLACK,
  background: dark ? BLACK : WHITE,
  cursor,
  ansi: Array.from({ length: 256 }, () => cursor),
  colorSchemeMode: dark ? 'dark' : 'light',
  cursorStyle: 'block',
  cursorBlink: false
})
const DARK = theme(true, [17, 17, 17])
const LIGHT = theme(false, [34, 34, 34])
const QUERIES = '\x1b]11;?\x07\x1b[?996n\x1b]12;?\x07\x1b]4;1;?\x07ready'

afterEach(_resetTerminalViewAttributesForTest)

it("follows the creating device's theme, then answers as the host once it leaves", () => {
  const socket = new AbortController()
  const device = { id: 'device-a', signal: socket.signal }
  const darkColors = terminalViewColorQueryReplyColors(DARK)
  const intent = getStartupTerminalIngressIntent({
    terminalColorQueryReplies: darkColors,
    ...admitPairedCreateColors(darkColors, DARK, device)
  })
  let replies = ''
  let emitted = ''
  const ingress = new PtyStartupIngress({
    intent,
    resolveHostColors: getTerminalViewerColors,
    write: (data) => (replies += data),
    onEmission: ({ data }) => (emitted += data)
  })
  const ask = () => {
    replies = ''
    emitted = ''
    ingress.accept(QUERIES)
    return { replies, emitted }
  }

  setPairedViewerColors(terminalViewColorQueryReplyColors(LIGHT))
  expect(ask()).toEqual({
    replies:
      '\x1b]11;rgb:0000/0000/0000\x1b\\\x1b[?997;1n\x1b]12;rgb:1111/1111/1111\x1b\\\x1b]4;1;rgb:1111/1111/1111\x1b\\',
    emitted: 'ready'
  })

  setDeviceTheme(device, LIGHT)
  setPairedViewerColors(darkColors)
  expect(ask()).toEqual({
    replies:
      '\x1b]11;rgb:ffff/ffff/ffff\x1b\\\x1b[?997;2n\x1b]12;rgb:2222/2222/2222\x1b\\\x1b]4;1;rgb:2222/2222/2222\x1b\\',
    emitted: 'ready'
  })

  socket.abort()
  forgetDeviceTheme(device.id)
  expect(ask()).toEqual({
    replies: '\x1b]11;rgb:0000/0000/0000\x1b\\',
    emitted: '\x1b[?996n\x1b]12;?\x07\x1b]4;1;?\x07ready'
  })

  // A push or create that outlives its socket must not bring the entry back.
  setDeviceTheme(device, LIGHT)
  admitPairedCreateColors(darkColors, DARK, device)
  expect(getPtyOwnerDeviceThemes().size).toBe(0)
})

it('ignores empty and non-numeric OSC 104 params without resetting palette slot 0', () => {
  const socket = new AbortController()
  const device = { id: 'device-a', signal: socket.signal }
  const darkColors = terminalViewColorQueryReplyColors(DARK)
  const intent = getStartupTerminalIngressIntent({
    terminalColorQueryReplies: darkColors,
    ...admitPairedCreateColors(darkColors, DARK, device)
  })
  let replies = ''
  const ingress = new PtyStartupIngress({
    intent,
    resolveHostColors: getTerminalViewerColors,
    write: (data) => (replies += data),
    onEmission: () => {}
  })
  const querySlots01 = () => {
    replies = ''
    ingress.accept('\x1b]4;0;?;1;?\x07')
    return replies
  }

  ingress.accept('\x1b]4;0;#aa0000;1;#00bb00\x07')
  expect(querySlots01()).toBe('\x1b]4;0;rgb:aaaa/0000/0000\x1b\\\x1b]4;1;rgb:0000/bbbb/0000\x1b\\')

  ingress.accept('\x1b]104;1;\x07')
  expect(querySlots01()).toBe('\x1b]4;0;rgb:aaaa/0000/0000\x1b\\\x1b]4;1;rgb:1111/1111/1111\x1b\\')

  ingress.accept('\x1b]4;1;#00bb00\x07\x1b]104;;1\x07')
  expect(querySlots01()).toBe('\x1b]4;0;rgb:aaaa/0000/0000\x1b\\\x1b]4;1;rgb:1111/1111/1111\x1b\\')

  ingress.accept('\x1b]4;1;#00bb00\x07\x1b]104;1;abc; ; 0 \x07\x1b]104; \x07\x1b]104;;\x07')
  expect(querySlots01()).toBe('\x1b]4;0;rgb:aaaa/0000/0000\x1b\\\x1b]4;1;rgb:1111/1111/1111\x1b\\')

  ingress.accept('\x1b]4;1;#00bb00\x07\x1b]104;0\x07')
  expect(querySlots01()).toBe('\x1b]4;0;rgb:1111/1111/1111\x1b\\\x1b]4;1;rgb:0000/bbbb/0000\x1b\\')

  ingress.accept('\x1b]4;0;#aa0000\x07\x1b]104;\x07')
  expect(querySlots01()).toBe('\x1b]4;0;rgb:1111/1111/1111\x1b\\\x1b]4;1;rgb:1111/1111/1111\x1b\\')

  ingress.accept('\x1b]4;0;#aa0000;1;#00bb00\x07\x1b]104\x07')
  expect(querySlots01()).toBe('\x1b]4;0;rgb:1111/1111/1111\x1b\\\x1b]4;1;rgb:1111/1111/1111\x1b\\')
})

it('drops a device that left while the daemon was unreachable on the next connection', async () => {
  let generation = 1
  const sent: string[] = []
  const lifecycle = new DaemonPtyConnectionLifecycle({
    client: {
      protocolVersion: 75,
      ensureConnected: async () => {},
      ensureConnectedWithin: async () => {},
      getLastAuthenticatedConnectionGeneration: () => generation,
      notify: (_type, payload) => sent.push(JSON.stringify(payload)) > 0,
      onEvent: () => () => {}
    },
    producers: { flushOwedResumes: () => {}, resyncBackgrounded: () => {} },
    respawn: { releasePendingRespawnAdoptionLease: () => {} },
    audit: { recordAuthenticatedIdentity: () => {} },
    scheduler: { scheduleCheckpointTimer: () => {} },
    onEvent: () => {}
  })
  const { signal } = new AbortController()
  setDeviceTheme({ id: 'device-a', signal }, DARK)
  setDeviceTheme({ id: 'device-b', signal }, LIGHT)
  await lifecycle.ensureConnected()
  lifecycle.syncDeviceThemes('device-b')
  forgetDeviceTheme('device-a')
  await lifecycle.ensureConnected()
  generation = 2
  await lifecycle.ensureConnected()

  expect(sent.map((payload) => JSON.parse(payload))).toEqual([
    { deviceThemes: { 'device-a': DARK, 'device-b': LIGHT }, replaceDeviceThemes: true },
    { deviceThemes: { 'device-b': LIGHT } },
    { deviceThemes: { 'device-b': LIGHT }, replaceDeviceThemes: true }
  ])
  setDeviceTheme({ id: 'device-a', signal }, DARK)
  applyPtyOwnerDeviceThemes({})
  expect([...getPtyOwnerDeviceThemes().keys()]).toEqual(['device-b', 'device-a'])
  applyPtyOwnerDeviceThemes(JSON.parse(sent[2] ?? ''))
  expect([...getPtyOwnerDeviceThemes().keys()]).toEqual(['device-b'])
})
