import { expect, it } from 'vitest'
import { tolerantComposerDecorationRegistration } from './plugin-theme-composer-decoration'

it('keeps only installed composer image slots from a paired host', () => {
  const parse = (value: unknown) => tolerantComposerDecorationRegistration.parse(value)
  const url = 'orca-plugin-image://installed/acme.theme/dev/theme-0-composer'
  const spriteUrl = 'orca-plugin-image://installed/acme.theme/dev/theme-0-composer-sprite'
  const cornerUrl = 'orca-plugin-image://installed/acme.theme/dev/theme-0-composer-corner'
  expect(parse({ url, spriteUrl, cornerUrl })).toEqual({ url, spriteUrl, cornerUrl })
  expect(parse({ url: 'https://example.org/strip', cornerUrl, spriteUrl })).toEqual({ cornerUrl })
  expect(parse({ url, cornerUrl: 'https://example.org/corner' })).toEqual({ url })
  expect(parse({ cornerUrl: spriteUrl })).toBeUndefined()
  expect(parse({ url, spriteUrl: 'https://example.org/image.png' })).toEqual({ url })
  expect(parse({ url: 'orca-plugin-image://installed/acme.theme/dev/theme-0' })).toBeUndefined()
  expect(parse({ url: 'orca-plugin-image://installed/%/dev/theme-0-composer' })).toBeUndefined()
})
