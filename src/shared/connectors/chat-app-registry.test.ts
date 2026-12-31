import { afterEach, describe, expect, it, vi } from 'vitest'
import { botConnectedChatApps, explicitRefSourceOf } from './chat-app-registry'
import { listsTeams } from '#shared/connector-cloud-features'

describe('explicitRefSourceOf URL host matching', () => {
  it('matches connector hosts only on a DNS label boundary', () => {
    const cases: [string, string | null][] = [
      ['https://slack.com/archives/C1', 'slack'],
      ['https://acme.slack.com/archives/C1', 'slack'],
      ['https://a.b.slack.com/archives/C1', 'slack'],
      ['https://feishu.cn/x', 'lark'],
      ['https://acme.larksuite.com/x', 'lark'],
      ['https://acme.larkoffice.com/x', 'lark'],
      ['https://github.com/stablyai/orca/issues/1', 'github'],
      ['https://www.github.com/stablyai/orca/issues/1', 'github'],
      ['https://linear.app/acme/issue/ENG-42', 'linear'],
      ['https://www.linear.app/acme/issue/ENG-42', 'linear'],
      ['https://notslack.com/archives/C123', null],
      ['https://myfeishu.cn/x', null],
      ['https://evil-larksuite.com/x', null],
      ['https://acme.notlarkoffice.com/x', null],
      ['https://evilgithub.com/stablyai/orca/issues/1', null],
      ['https://notlinear.app/acme/issue/ENG-42', null],
      ['https://www.notgithub.com/stablyai/orca/issues/1', null],
      ['https://www.notlinear.app/acme/issue/ENG-42', null]
    ]
    expect(cases.map(([url]) => explicitRefSourceOf(url))).toEqual(
      cases.map(([, source]) => source)
    )
  })

  const account = 'plugin:acme.my-app/my-app//Team notes'
  const titles = ['plugin: auth', 'plugin:releases', account, `${account}: draft`]
  titles.push(`${account}:room:group/extra`, `${account}:draft:workspace`)
  const places = [`${account}:room%3A1:group`, `${account}:workspace`]
  afterEach(() => vi.unstubAllGlobals())

  it.each([
    ['off', null],
    ['main', 'plugin']
  ])('leaves a search for a title alone, with chat app plugins %s', async (mode, source) => {
    vi.resetModules()
    vi.stubGlobal('ORCA_CHAT_APP_PLUGINS', mode)
    const { explicitRefSourceOf: sourceOf } = await import('./chat-app-registry')
    expect(titles.map(sourceOf)).toEqual(titles.map(() => null))
    expect(places.map(sourceOf)).toEqual([source, source])
    expect(['telegram:1:2', 'plugin:a/b//c:room:group'].map(sourceOf)).toEqual([
      'telegram',
      'plugin'
    ])
  })
})

it('names Teams to an agent only while the cloud lists it, whatever company is still saved', () => {
  const companyId = '11111111-1111-4111-8111-111111111111'
  const bot = { teamsCompanies: [{ companyId, state: 'installed' as const, since: 1 }] }
  const told = (listed: string[] | null) =>
    botConnectedChatApps(bot, {
      cloudHasTeams: listsTeams(listed && new Set(listed))
    })
  expect([told(null), told(['slack.teams']), told(['teams'])]).toEqual([[], [], ['teams']])
  expect(botConnectedChatApps(bot)).toEqual([])
})
