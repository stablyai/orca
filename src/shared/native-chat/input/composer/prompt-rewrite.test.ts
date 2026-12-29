import { expect, it } from 'vitest'
import { canRewritePrompt, cleanPromptRewriteOutput, promptRewriteRange } from './prompt-rewrite'

it('keeps word separators outside a rewrite and round-trips the original selection', () => {
  const draft = 'Before\n  Find out why  \nAfter'
  const { from, to, text } = promptRewriteRange(draft, 6, 24)
  expect(text).toBe('Find out why')
  const edited = `${draft.slice(0, from)}Explain${draft.slice(to)}`
  expect(edited).toBe('Before\n  Explain  \nAfter')
  expect(`${edited.slice(0, from)}${text}${edited.slice(from + 7)}`).toBe(draft)
})

it('rejects generated commands and serialized editor references before insertion', () => {
  expect(canRewritePrompt(' \n/clear')).toBe(false)
  expect(canRewritePrompt('Inspect [Image](orca-image:sample)')).toBe(false)
  expect(canRewritePrompt('Ask [Bot: helper](bot:sample)')).toBe(false)
  expect(canRewritePrompt('Compare "legacyLogin" with "authenticateUser"')).toBe(true)
})

it('preserves prompt text that resembles provider metadata', () => {
  const raw = '{"text":"Keep this JSON"}\r\n[Tokens] 1024\r\nLiteral </think>'
  expect(cleanPromptRewriteOutput(raw)).toBe(
    '{"text":"Keep this JSON"}\n[Tokens] 1024\nLiteral </think>'
  )
})
