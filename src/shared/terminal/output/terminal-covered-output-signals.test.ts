import { expect, it } from 'vitest'
import { CoveredOutputSignals } from './terminal-covered-output-signals'

const RESET = '\x1b[?2004l\x1b[?2031l'
const ST = '\x1b\\'

// Each expectation is what the app's terminal does with that output, without what it draws.
it.each([
  ['an inline image with a padded number', '\x1b]01337;File=inline=1:QUJD\x07', ''],
  ['a link with a control in its number', '\x1b]\x008;;https://a.b\x07text', ''],
  ['a title that starts inside a color', '\x1b[31\x9d0;done\x07', '\x1b]0;done\x07'],
  ['a title that starts after a lone escape', '\x1b\x9d0;done\x07', '\x1b]0;done\x07'],
  ['a clipboard write that an 8-bit control ends', '\x1b]52;c;aG\x85k=\x07', '\x07'],
  [
    'a status record with an 8-bit control',
    '\x1b]9999;{"a":"b\x85"}\x07',
    '\x1b]9999;{"a":"b"}\x07'
  ],
  ['a full reset', '\x1b[?2031h\x1bc', `\x1b[?2031h${RESET}\x1b]7501;state=clear${ST}`],
  ['a soft reset', '\x1b[?2031h\x1b[!p', `\x1b[?2031h${RESET}`],
  ['a padded mode', '\x1b[?02031h', '\x1b[?2031h'],
  ['a mode with a bell inside', '\x1b[?20\x0731h', '\x1b[?2031h\x07']
])('reads %s as the terminal does', (_what, output, signals) => {
  expect(new CoveredOutputSignals().read(output)).toBe(signals)
  const split = new CoveredOutputSignals()
  expect([...output].map((char) => split.read(char)).join('')).toBe(signals)
})

it('keeps only a stand-in for a color that never ends, and still rings', () => {
  const signals = new CoveredOutputSignals()
  expect(signals.read(`\x1b[1\x07${'1;'.repeat(5000)}`)).toBe('\x07')
  expect(signals.openSequence).toBe('\x1b[0<')
  expect(signals.read('?2004h\x1b]0;a\x07')).toBe('\x1b]0;a\x07')
})
