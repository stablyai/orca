import { expect, it } from 'vitest'
import { escapeTerminalControlCharacters } from './terminal-control-character-escape'

it('renders CRLF as one line break only when line breaks are allowed', () => {
  const body = 'Run the tests:\r\npnpm test\rWorking'

  expect(escapeTerminalControlCharacters(body)).toBe('Run the tests:\npnpm test\\x0dWorking')
  expect(escapeTerminalControlCharacters(body, true)).toBe(
    'Run the tests:\\x0d\\x0apnpm test\\x0dWorking'
  )
})
