import { expect, it } from 'vitest'
import { parseUnsentTerminalInput, terminalOnlyWords } from './unsent-terminal-input'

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
})

// Words found inside an earlier prompt were dropped as already shown.
it('drops words from the line only where the chat took them from it', () => {
  expect(terminalOnlyWords('port', undefined, { prompt: 'sort by port', interrupted: true })).toBe(
    'port'
  )
  expect(terminalOnlyWords('sort by\n port', undefined, { prompt: 'sort by port' })).toBe(
    'sort by\n port'
  )
  expect(
    terminalOnlyWords('sort by\n port', undefined, { prompt: 'sort by port', interrupted: true })
  ).toBe('')
  expect(terminalOnlyWords('first queued\nhalf written\nwords', 'half written words')).toBe(
    'first queued'
  )
})
