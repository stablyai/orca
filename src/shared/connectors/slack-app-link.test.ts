import { expect, it } from 'vitest'
import { slackAppLinkOf } from './slack-app-link'
import { slackThreadUrl } from './slack-mirror-state'

it('opens the same thread or DM in the Slack app that the web link opens', () => {
  expect(slackAppLinkOf(slackThreadUrl('T0123ABCD:C0456EFGH:1795415167.287389')!)).toBe(
    'slack://channel?team=T0123ABCD&id=C0456EFGH&message=1795415167.287389&thread_ts=1795415167.287389'
  )
  expect(slackAppLinkOf(slackThreadUrl('T0123ABCD:C0456EFGH:1795415167')!)).toBe(
    'slack://channel?team=T0123ABCD&id=C0456EFGH&message=1795415167&thread_ts=1795415167'
  )
  expect(slackAppLinkOf('https://app.slack.com/client/T0123ABCD/D0456EFGH')).toBe(
    'slack://channel?team=T0123ABCD&id=D0456EFGH'
  )
  // Other links, and a thread link naming another channel, stay in the browser.
  expect(
    [
      'https://acme.slack.com/archives/C0456EFGH/p1795415167287389',
      'https://app.slack.com/client/T0123ABCD/C0456EFGH/thread/C0999-1795415167.287389',
      'https://app.slack.com.evil.test/client/T0123ABCD/C0456EFGH',
      'https://example.com/'
    ].map(slackAppLinkOf)
  ).toEqual([null, null, null, null])
})
