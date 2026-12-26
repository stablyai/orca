import { describe, expect, it } from 'vitest'
import { explicitRefSourceOf, wrongSourceRefusal } from './chat-app-registry'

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

  it('refuses www.github.com and www.linear.app URLs on chat-app commands', () => {
    expect(wrongSourceRefusal('slack', 'https://www.github.com/stablyai/orca/issues/1')).toEqual({
      code: 'invalid_argument',
      message:
        '`orca slack` works only in Slack. On GitHub use `gh`, on Linear `orca linear`; to answer where you were woken, `orca bot reply`.'
    })
    expect(wrongSourceRefusal('slack', 'https://www.linear.app/acme/issue/ENG-42')).toEqual({
      code: 'invalid_argument',
      message:
        '`orca slack` works only in Slack. On GitHub use `gh`, on Linear `orca linear`; to answer where you were woken, `orca bot reply`.'
    })
  })
})
