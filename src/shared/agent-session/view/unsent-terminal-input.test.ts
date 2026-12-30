import { expect, it } from 'vitest'
import { isSameTerminalText, parseUnsentTerminalInput } from './unsent-terminal-input'

// A label read as plain words lets a move or a send delete the picture or paste without asking.
it('tells pictures and pastes from words, also where a narrow terminal wraps the label', () => {
  expect(parseUnsentTerminalInput('sort by port\n\nthen by name')).toMatchObject({
    words: 'sort by port\n\nthen by name',
    loss: null
  })
  expect(parseUnsentTerminalInput('what is on [Image\n#1] here')).toMatchObject({
    words: 'what is on  here',
    loss: 'picture'
  })
  expect(parseUnsentTerminalInput('[Pasted text #2 +29\nlines] fix this')).toMatchObject({
    words: 'fix this',
    loss: 'paste'
  })
  expect(parseUnsentTerminalInput('[Image #1] [Pasted Content 2048 chars] #2')).toMatchObject({
    words: '',
    loss: 'picture-and-paste'
  })
  // Claude puts no number behind its label, so this one was typed.
  expect(parseUnsentTerminalInput('[Pasted text #1] #2')).toMatchObject({ words: '#2' })
  expect(parseUnsentTerminalInput('    if ready:\n        dock()')).toMatchObject({
    words: '    if ready:\n        dock()',
    loss: null
  })
  expect(parseUnsentTerminalInput('   \n  ')).toMatchObject({ words: '', loss: null })
})

// Words told apart by a shared spelling were cut or taken for already saved.
it('takes two texts for the same only when just their line breaks differ', () => {
  expect(isSameTerminalText('sort by\nport', 'sort by port')).toBe(true)
  expect(isSameTerminalText('match a  b', 'match a b')).toBe(false)
  expect(isSameTerminalText('if ready:\n    dock()', 'if ready:\n  dock()')).toBe(false)
  expect(isSameTerminalText('    if ready:\n        dock()', '  if ready:\n        dock()')).toBe(
    false
  )
  expect(isSameTerminalText('report', 're')).toBe(false)
  expect(isSameTerminalText('ab', 'a b')).toBe(false)
})
