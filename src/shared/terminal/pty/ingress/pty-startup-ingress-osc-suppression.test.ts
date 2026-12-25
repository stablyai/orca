import { expect, it } from 'vitest'
import { getStartupTerminalIngressIntent } from '../../../../main/ipc/pty/host-env/terminal-startup-color-query-replies'
import { PtyStartupIngress } from './pty-startup-ingress'
import { parsePtyStartupIngressIntent } from './pty-startup-ingress-intent'
import type { PtyStartupIngressOptions } from './pty-startup-ingress-contract'

const COLORS = { foreground: '#bfbdb6', background: '#0a0e14' }
const intentFor = (args: Parameters<typeof getStartupTerminalIngressIntent>[0]) =>
  getStartupTerminalIngressIntent({
    terminalColorQueryReplies: COLORS,
    launcherColorQueryReplies: COLORS,
    ...args
  })

function runIngress(opts: Partial<PtyStartupIngressOptions>, input: string) {
  const writes: string[] = []
  const emissions: string[] = []
  const ingress = new PtyStartupIngress({
    resolveHostColors: () => COLORS,
    write: (data) => writes.push(data),
    onEmission: (e) => emissions.push(e.data),
    ...opts
  })
  ingress.accept(input)
  return { ingress, writes, emitted: emissions.join('') }
}

it('suppresses OSC color queries and relayed replies for agy/jcode while still answering Codex', () => {
  for (const args of [
    { launchAgent: 'antigravity' },
    { telemetry: { agent_kind: 'antigravity' } },
    { command: 'agy' },
    { command: 'C:\\Tools\\agy.exe --mode auto' },
    { launchAgent: 'jcode' }
  ]) {
    expect(parsePtyStartupIngressIntent(intentFor(args))?.suppressColorQueryReplies).toBe(true)
  }

  const conpty = runIngress(
    { intent: intentFor({ launchAgent: 'antigravity' }), ownerBackend: 'windows-conpty' },
    '\x1b]133;C\x07\x1b]11;?\x07\x1b]10;?\x07\x1b]4;0;?\x07\x1b]12;?\x07\x1b]10;#ffffff;?\x07ready'
  )
  expect(conpty.writes).toEqual([])
  expect(conpty.emitted).toBe('\x1b]133;C\x07\x1b]10;#ffffff\x1b\\ready')
  expect(conpty.ingress.answerLiveQueryReply('\x1b]11;rgb:0a0a/0e0e/1414\x1b\\')).toBe(true)
  expect(conpty.ingress.answerLiveQueryReply('\x1bP>|orca\x1b\\')).toBe(true)
  expect(conpty.writes).toEqual(['\x1bP>|orca\x1b\\'])

  expect(
    runIngress({ suppressColorQueryReplies: true, ownerBackend: 'windows-conpty' }, '\x1b]11;?\x07')
      .writes
  ).toEqual([])
  const codexIntent = intentFor({ launchAgent: 'codex', launcherColorQueryReplies: undefined })
  expect(
    runIngress({ intent: codexIntent, ownerBackend: 'posix-pty' }, '\x1b]11;?\x07').writes
  ).toEqual(['\x1b]11;rgb:0a0a/0e0e/1414\x1b\\'])
})
