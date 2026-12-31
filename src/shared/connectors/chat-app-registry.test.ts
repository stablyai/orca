import { describe, expect, it } from 'vitest'
import { explicitRefSourceOf } from './chat-app-registry'

describe('explicitRefSourceOf URL host matching', () => {
  it('matches connector hosts only on a DNS label boundary', () => {
    const cases: [string, string | null][] = [
      ['https://slack.com/archives/C1', 'slack'],
      ['https://acme.slack.com/archives/C1', 'slack'],
      ['https://a.b.slack.com/archives/C1', 'slack'],
      ['https://feishu.cn/x', 'lark'],
      ['https://acme.larksuite.com/x', 'lark'],
      ['https://acme.larkoffice.com/x', 'lark'],
      ['https://notslack.com/archives/C123', null],
      ['https://myfeishu.cn/x', null],
      ['https://evil-larksuite.com/x', null],
      ['https://acme.notlarkoffice.com/x', null]
    ]
    expect(cases.map(([url]) => explicitRefSourceOf(url))).toEqual(
      cases.map(([, source]) => source)
    )
  })
})
