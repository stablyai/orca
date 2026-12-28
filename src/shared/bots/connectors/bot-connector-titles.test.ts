import { afterEach, expect, it, vi } from 'vitest'
import { botConnectorTitles } from './bot-connector-titles'

afterEach(() => {
  vi.restoreAllMocks()
})

it('groups and disambiguates connector services and hints consistently on a tr-TR system locale', () => {
  const lower = String.prototype.toLocaleLowerCase
  vi.spyOn(String.prototype, 'toLocaleLowerCase').mockImplementation(function (
    this: string,
    locales?: Intl.LocalesArgument
  ) {
    return lower.call(this, locales ?? 'tr-TR')
  })

  const titles = botConnectorTitles(
    [
      { key: 'a', service: 'JIRA', hints: ['API', 'team-a'] },
      { key: 'b', service: 'jira', hints: ['api', 'team-b'] }
    ],
    ' · '
  )

  expect(titles.get('a')).toEqual({ service: 'JIRA', name: 'team-a' })
  expect(titles.get('b')).toEqual({ service: 'jira', name: 'team-b' })
})
