import { describe, expect, it } from 'vitest'
import { formatCloudBotRunOpenLink, parseCloudBotRunOpenLink } from './cloud-bots-run-open-link'

const RUN = 'cbr_0123456789abcdef01234567'

describe('orca://cloud-bots/run links', () => {
  it('round-trips a run and an optional task', () => {
    const link = formatCloudBotRunOpenLink({ runId: RUN, taskKey: 'fix-retry-test' })
    expect(link).toBe(`orca://cloud-bots/run?id=${RUN}&task=fix-retry-test`)
    expect(parseCloudBotRunOpenLink(link)).toEqual({ runId: RUN, taskKey: 'fix-retry-test' })
    expect(
      parseCloudBotRunOpenLink(formatCloudBotRunOpenLink({ runId: RUN, taskKey: null }))
    ).toEqual({
      runId: RUN,
      taskKey: null
    })
  })

  it('refuses a bad id or task, extra or repeated params, and other links', () => {
    for (const value of [
      'orca://cloud-bots/run?id=run-1',
      `orca://cloud-bots/run?id=${RUN}&task=Bad_Task`,
      `orca://cloud-bots/run?id=${RUN}&task=../x`,
      `orca://cloud-bots/run?id=${RUN}&action=takeover`,
      `orca://cloud-bots/run?id=${RUN}&id=${RUN}`,
      `orca://cloud-bots/run?task=fix`,
      `orca://cloud-bots/runs?id=${RUN}`,
      `orca://cloud-bots/link?t=AbCdEfGhIjKlMnOpQrSt_-`,
      `https://example.test/cloud-bots/run?id=${RUN}`
    ]) {
      expect(parseCloudBotRunOpenLink(value), value).toBeNull()
    }
  })
})
