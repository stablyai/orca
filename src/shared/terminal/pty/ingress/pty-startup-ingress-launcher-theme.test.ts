import { afterEach, expect, it } from 'vitest'
import { getStartupTerminalIngressIntent } from '../../../../main/ipc/pty/host-env/terminal-startup-color-query-replies'
import { PtyStartupIngress } from './pty-startup-ingress'
import { setPtyOwnerLauncherThemes } from './pty-owner-color-query-colors'
import {
  TERMINAL_VIEW_ANSI_COLOR_COUNT,
  type TerminalViewAttributes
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

function pinnedIngress(launcherColorKey: string) {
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
