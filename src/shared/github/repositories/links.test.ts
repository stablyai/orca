import { expect, it } from 'vitest'
import { findGitHubIssueOrPRLinkInText } from './links'

it.each([
  '**https://github.com/acme/app/issues/42**',
  'Fix **https://github.com/acme/app/issues/42** (see https://github.com/acme/app/issues/43)',
  'Fix *https://github.com/acme/app/issues/42*.',
  'Fix __https://github.com/acme/app/issues/42__',
  '***https://github.com/acme/app/issues/42***',
  '**https://github.com/acme/app/issues/42.**',
  '~~https://github.com/acme/app/issues/41~~ https://github.com/acme/app/issues/42',
  '~~**https://github.com/acme/app/issues/41** (superseded)~~ use https://github.com/acme/app/issues/42',
  '~~https://github.com/acme/app/issues/41 (superseded)~~ use https://github.com/acme/app/issues/42',
  '~~~\nhttps://github.com/acme/app/issues/42\n~~~\nhttps://github.com/acme/app/issues/43',
  'about ~~5 https://github.com/acme/app/issues/42\n\nand ~~6 https://github.com/acme/app/issues/43 x~~',
  '**Fix https://github.com/acme/app/issues/42** then https://github.com/acme/app/issues/43',
  '请修复 https://github.com/acme/app/issues/42，参考 https://github.com/acme/app/issues/43',
  '请修复 https://github。com/acme/app/issues/42，参考 https://github.com/acme/app/issues/43',
  'https://github.com/acme/app/issues/42已修复'
])('links the first issue, not a later one, in %s', (text) => {
  expect(findGitHubIssueOrPRLinkInText(text)).toEqual({
    slug: { host: 'github.com', owner: 'acme', repo: 'app' },
    type: 'issue',
    number: 42
  })
})
