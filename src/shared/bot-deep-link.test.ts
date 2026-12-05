import { expect, it } from 'vitest'
import { formatTerminalDeepLink, parseTerminalDeepLink } from './bot-deep-link'

it('round-trips the terminal handle the CLI prints', () => {
  const handle = 'term_0f8b6a2c-3d4e-4f50-8a1b-2c3d4e5f6a7b'
  const link = formatTerminalDeepLink({ handle })
  expect(link).toBe(`orca://terminal/${handle}`)
  expect(parseTerminalDeepLink(link)).toEqual({ handle })
  expect(parseTerminalDeepLink(` ${link}/ `)).toEqual({ handle })
})

it('takes nothing but one bounded term_ handle', () => {
  for (const value of [
    'orca://terminal/',
    'orca://terminal/term_',
    'orca://terminal/structworker_abc',
    'orca://terminal/term_a/b',
    'orca://terminal/term_a%20b',
    'orca://terminal/term_%2e%2e',
    'orca://terminal/term_a;rm',
    `orca://terminal/term_${'a'.repeat(129)}`,
    'orca://terminal?handle=term_abc',
    'orca://bot/term_abc',
    'https://terminal/term_abc',
    'not a link'
  ]) {
    expect(parseTerminalDeepLink(value)).toBeNull()
  }
})
