import { afterEach, expect, it } from 'vitest'
import { getStartupTerminalIngressIntent } from '../../../../main/ipc/pty/host-env/terminal-startup-color-query-replies'
import { PtyStartupIngress } from './pty-startup-ingress'
import { setPtyOwnerLauncherThemes } from './pty-owner-color-query-colors'

const DARK = { foreground: '#e6e6e6', background: '#141414' }
const LIGHT = { foreground: '#141414', background: '#f5f5f5' }
const HOST = { foreground: '#ffffff', background: '#336699' }

afterEach(() => setPtyOwnerLauncherThemes({}))

function pinnedIngress(launcherColorKey: string) {
  const writes: string[] = []
  const ingress = new PtyStartupIngress({
    intent: getStartupTerminalIngressIntent({
      terminalColorQueryReplies: DARK,
      launcherColorQueryReplies: DARK,
      launcherColorKey
    }),
    resolveHostColors: () => HOST,
    write: (data) => writes.push(data),
    onEmission: () => {}
  })
  return (query: string): string[] => {
    writes.length = 0
    ingress.accept(query)
    return [...writes]
  }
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
