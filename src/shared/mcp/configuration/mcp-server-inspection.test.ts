import { describe, expect, it } from 'vitest'
import { summarizeMcpServer } from './mcp-server-inspection'

describe('summarizeMcpServer', () => {
  it('masks Slack xapp- app-level tokens even under non-secret env key names', () => {
    const summary = summarizeMcpServer('slack-socket', {
      command: 'npx',
      env: {
        SLACK_APP: 'xapp-1-A0123456789-1234567890123-madeupexample',
        SLACK_BOT: 'xoxb-1234567890-madeupexample',
        SLACK_MODE: 'xapp-dev',
        SERVICE: 'xapp-controller-service',
        HOST: 'linuxapp-deployment-1',
        NODE_ENV: 'production'
      }
    })

    expect(summary.status).toBe('enabled')
    expect(summary.env).toEqual({
      SLACK_APP: '••••••••',
      SLACK_BOT: '••••••••',
      SLACK_MODE: 'xapp-dev',
      SERVICE: 'xapp-controller-service',
      HOST: 'linuxapp-deployment-1',
      NODE_ENV: 'production'
    })
  })
})
