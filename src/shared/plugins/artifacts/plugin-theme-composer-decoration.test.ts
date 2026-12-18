import { expect, it } from 'vitest'
import { tolerantComposerDecorationRegistration } from './plugin-theme-composer-decoration'

it('keeps only installed composer image slots from a paired host', () => {
  const parse = (value: unknown) => tolerantComposerDecorationRegistration.parse(value)
  const url = 'orca-plugin-image://installed/acme.theme/dev/theme-0-composer'
  const spriteUrl = 'orca-plugin-image://installed/acme.theme/dev/theme-0-composer-sprite'
  expect(parse({ url, spriteUrl })).toEqual({ url, spriteUrl })
  expect(parse({ url, spriteUrl: 'https://example.org/image.png' })).toEqual({ url })
  expect(parse({ url: 'orca-plugin-image://installed/acme.theme/dev/theme-0' })).toBeUndefined()
  expect(parse({ url: 'orca-plugin-image://installed/%/dev/theme-0-composer' })).toBeUndefined()
})
