import { describe, expect, it } from 'vitest'
import { parseRunReference } from './cloud-bots-run-reference'

const RUN = 'cbr_0123456789abcdef01234567'
const TOKEN = 'AbCdEfGhIjKlMnOpQrSt_-'

describe('run references', () => {
  it('reads a run id, the Orca deep link and a Slack run link', () => {
    expect(parseRunReference(` ${RUN} `)).toEqual({ kind: 'run', runId: RUN })
    expect(parseRunReference(`orca://cloud-bots/link?t=${TOKEN}`)).toEqual({
      kind: 'link',
      token: TOKEN
    })
    expect(parseRunReference(`https://connector.orca.dev/cb/${TOKEN}`)).toEqual({
      kind: 'link',
      token: TOKEN
    })
  })

  it('refuses anything else before a request', () => {
    for (const value of [
      'run-1',
      `cbr_${'g'.repeat(24)}`,
      `orca://cloud-bots/link?t=short`,
      `orca://cloud-bots/link?t=${TOKEN}x`,
      `orca://cloud-bots/run?t=${TOKEN}`,
      `http://connector.orca.dev/cb/${TOKEN}`,
      `https://user:pw@connector.orca.dev/cb/${TOKEN}`,
      `https://connector.orca.dev/cb/${TOKEN}/extra`,
      `https://connector.orca.dev/x/cb/${TOKEN}`,
      `javascript:alert(1)`,
      ''
    ]) {
      expect(parseRunReference(value), value).toBeNull()
    }
  })
})
