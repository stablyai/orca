import { afterEach, expect, it } from 'vitest'
import { getStartupTerminalIngressIntent } from '../../../../main/ipc/pty/host-env/terminal-startup-color-query-replies'
import { PtyStartupIngress } from './pty-startup-ingress'
import { setPtyOwnerLauncherThemes } from './pty-owner-color-query-colors'
import type { PtyOwnerBackend } from '../lifecycle/pty-owner-backend'
import {
  TERMINAL_VIEW_ANSI_COLOR_COUNT,
  type TerminalViewAttributes,
  type TerminalViewRgb
} from '../../protocol/queries/terminal-view-attributes'

const DARK = { foreground: '#e6e6e6', background: '#141414' }
const LIGHT = { foreground: '#141414', background: '#f5f5f5' }
const HOST = { foreground: '#ffffff', background: '#336699' }
const DARK_ATTRIBUTES: TerminalViewAttributes = {
  foreground: [230, 230, 230],
  background: [20, 20, 20],
  cursor: [200, 100, 0],
  ansi: Array.from({ length: TERMINAL_VIEW_ANSI_COLOR_COUNT }, (_, i) => [i, i, i]),
  colorSchemeMode: 'dark',
  cursorStyle: 'block',
  cursorBlink: false
}
let hostColors = HOST

afterEach(() => {
  setPtyOwnerLauncherThemes({})
  hostColors = HOST
})

function pinnedIngress(launcherColorKey: string, ownerBackend?: PtyOwnerBackend) {
  const writes: string[] = []
  const emissions: string[] = []
  const ingress = new PtyStartupIngress({
    intent: getStartupTerminalIngressIntent({
      terminalColorQueryReplies: DARK,
      launcherColorQueryReplies: DARK,
      launcherViewAttributes: DARK_ATTRIBUTES,
      launcherColorKey
    }),
    resolveHostColors: () => hostColors,
    ...(ownerBackend ? { ownerBackend } : {}),
    write: (data) => writes.push(data),
    onEmission: (emission) => emissions.push(emission.data)
  })
  const ask = (query: string): string[] => {
    writes.length = 0
    emissions.length = 0
    ingress.accept(query)
    return [...writes]
  }
  return Object.assign(ask, { emitted: () => emissions.join('') })
}

it("a pinned PTY answers OSC 11 and ?996n with its own client's latest theme, never another client's", () => {
  setPtyOwnerLauncherThemes({ 'client-a': { colors: DARK }, 'client-b': { colors: LIGHT } })
  const ask = pinnedIngress('client-a')
  expect(ask('\x1b]11;?\x07')).toEqual(['\x1b]11;rgb:1414/1414/1414\x1b\\'])
  expect(ask('\x1b[?996n')).toEqual(['\x1b[?997;1n'])

  // Client B switches to dark: client A's PTY keeps answering with A's theme.
  setPtyOwnerLauncherThemes({ 'client-a': { colors: DARK }, 'client-b': { colors: DARK } })
  expect(ask('\x1b]11;?\x07')).toEqual(['\x1b]11;rgb:1414/1414/1414\x1b\\'])

  // Client A switches to light: the answers follow it.
  setPtyOwnerLauncherThemes({ 'client-a': { colors: LIGHT }, 'client-b': { colors: DARK } })
  expect(ask('\x1b]11;?\x07')).toEqual(['\x1b]11;rgb:f5f5/f5f5/f5f5\x1b\\'])
  expect(ask('\x1b[?996n')).toEqual(['\x1b[?997;2n'])

  // Client A left: the host-wide theme answers instead of A's last one.
  setPtyOwnerLauncherThemes({ 'client-b': { colors: DARK } })
  expect(ask('\x1b]11;?\x07')).toEqual(['\x1b]11;rgb:3333/6666/9999\x1b\\'])
})

it('a pinned PTY whose client left answers OSC 4/12 from its launch palette only while it matches, else passes them on', () => {
  const ask = pinnedIngress('client-a')

  // The host-wide theme still matches the launch palette's colours: that palette answers.
  hostColors = DARK
  expect(ask('\x1b]4;1;?\x07')).toEqual(['\x1b]4;1;rgb:0101/0101/0101\x1b\\'])
  expect(ask('\x1b]12;?\x07')).toEqual(['\x1b]12;rgb:c8c8/6464/0000\x1b\\'])

  // Another host-wide theme: unanswered here, so the queries reach the host-wide responders intact.
  hostColors = LIGHT
  expect(ask('\x1b]4;1;?\x07')).toEqual([])
  expect(ask.emitted()).toBe('\x1b]4;1;?\x07')
  expect(ask('\x1b]12;?\x07')).toEqual([])
  expect(ask.emitted()).toBe('\x1b]12;?\x07')

  // A live client without a palette still keeps them silent rather than answered with another theme.
  setPtyOwnerLauncherThemes({ 'client-a': { colors: LIGHT } })
  expect(ask('\x1b]4;1;?\x07')).toEqual([])
  expect(ask.emitted()).toBe('')
})

it('a lapsed pin passes its unanswered OSC 4/12 on under ConPTY too, as an unpinned PTY does', () => {
  hostColors = LIGHT
  const conpty = pinnedIngress('client-a', 'windows-conpty')
  expect(conpty('\x1b]4;1;?\x07')).toEqual([])
  expect(conpty.emitted()).toBe('\x1b]4;1;?\x07')
  expect(conpty('\x1b]12;?\x07')).toEqual([])
  expect(conpty.emitted()).toBe('\x1b]12;?\x07')
})

it("drops an app's palette and cursor colours when its client's palette changes, as the viewer's repaint does", () => {
  const theme = (ansi1: number, cursor: TerminalViewRgb = [200, 100, 0]) => ({
    colors: DARK,
    attributes: {
      ...DARK_ATTRIBUTES,
      cursor,
      ansi: DARK_ATTRIBUTES.ansi.map((rgb, i): TerminalViewRgb =>
        i === 1 ? [ansi1, ansi1, ansi1] : rgb
      )
    }
  })
  setPtyOwnerLauncherThemes({ 'client-a': theme(1) })
  const ask = pinnedIngress('client-a')
  ask('\x1b]4;1;rgb:00/ff/00\x07\x1b]12;rgb:00/00/ff\x07ok')
  const green = ['\x1b]4;1;rgb:0000/ffff/0000\x1b\\']
  const blueCursor = ['\x1b]12;rgb:0000/0000/ffff\x1b\\']
  expect(ask('\x1b]4;1;?\x07')).toEqual(green)

  // An identical push, or another client's change, keeps the app's colours.
  setPtyOwnerLauncherThemes({ 'client-a': theme(1) })
  setPtyOwnerLauncherThemes({ 'client-a': theme(1), 'client-b': { colors: LIGHT } })
  expect(ask('\x1b]4;1;?\x07')).toEqual(green)
  expect(ask('\x1b]12;?\x07')).toEqual(blueCursor)

  // Same foreground and background, another slot 1: the new palette answers.
  setPtyOwnerLauncherThemes({ 'client-a': theme(9) })
  expect(ask('\x1b]4;1;?\x07')).toEqual(['\x1b]4;1;rgb:0909/0909/0909\x1b\\'])
  expect(ask('\x1b]12;?\x07')).toEqual(['\x1b]12;rgb:c8c8/6464/0000\x1b\\'])

  // A cursor-only change drops them too.
  ask('\x1b]4;1;rgb:00/ff/00\x07ok')
  setPtyOwnerLauncherThemes({ 'client-a': theme(9, [1, 2, 3]) })
  expect(ask('\x1b]4;1;?\x07')).toEqual(['\x1b]4;1;rgb:0909/0909/0909\x1b\\'])
})
