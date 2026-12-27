import { expect, it } from 'vitest'
import { HeadlessEmulator } from '../../../main/daemon/emulation/headless-emulator'
import { readKimiComposerDraft } from './kimi-composer'

/** `‸` marks where Kimi parks its hidden native cursor. */
async function draftOf(screen: string): Promise<string | null> {
  const emulator = new HeadlessEmulator({ cols: 32, rows: 12, scrollback: 0 })
  await emulator.write(`\x1b[?25l${screen.replaceAll('\n', '\r\n').replace('‸', '\x1b7')}\x1b8`)
  const draft = readKimiComposerDraft(emulator.getCursorLineContext())
  emulator.dispose()
  return draft
}
const TOP = '╭──────────────────────────────╮'
const BOTTOM = '╰──────────────────────────────╯'

it.each([
  ['an empty box', `${TOP}\n│ > ‸                          │\n${BOTTOM}`, ''],
  [
    'a box joined to the panel above, over a menu',
    `├──────────────────────────────┤\n│ > /he‸                       │\n${BOTTOM}\n    help`,
    '/he'
  ],
  [
    'a box faded on focus-out',
    `\x1b[2m${TOP}\n│ > please do not del‸         │\n${BOTTOM}\x1b[22m`,
    'please do not del'
  ],
  [
    'rows around the caret',
    `╭─── ↑ 2 more ─────────────────╮\n│ > one                        │\n│   two‸ three                 │\n│   four                       │\n╰─── ↓ 1 more ─────────────────╯`,
    'one\ntwo three\nfour'
  ],
  [
    'text below an empty first row',
    `${TOP}\n│ > ‸                          │\n│   later                      │\n${BOTTOM}`,
    'later'
  ],
  [
    'shell mode before its command',
    `╭ ! shell mode ────────────────╮\n│ ! ‸                          │\n${BOTTOM}`,
    '!'
  ],
  [
    'shell mode',
    `╭ ! shell mode ────────────────╮\n│ ! rm -rf‸                    │\n${BOTTOM}`,
    '!rm -rf'
  ],
  [
    'a coloured predicted prompt',
    `${TOP}\n│ > ‸ \x1b[38;2;136;136;136mrun the tests\x1b[39m            │\n${BOTTOM}`,
    null
  ],
  [
    'an indented draft with the caret at its start',
    `${TOP}\n│ > ‸  deploy it               │\n${BOTTOM}`,
    null
  ],
  [
    'an argument hint',
    `${TOP}\n│ > /model ‸ \x1b[38;2;90;90;90m<name>\x1b[39m            │\n${BOTTOM}`,
    '/model'
  ],
  [
    'a recalled prompt with the caret at its start',
    `${TOP}\n│ > ‸deploy it                 │\n${BOTTOM}`,
    null
  ],
  ['the cursor under the box', `${TOP}\n│ > typed                      │\n${BOTTOM}\n‸`, null],
  ['another box', `${TOP}\n│ Allow this command?‸         │\n${BOTTOM}`, null],
  ['a box still being painted', `${TOP}\n│ > typed‸                     │`, null]
])('reads %s', async (_, screen, draft) => {
  expect(await draftOf(screen)).toBe(draft)
})
