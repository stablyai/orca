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

  it('masks GitHub fine-grained PATs, GitLab PATs and AWS access key IDs', () => {
    const summary = summarizeMcpServer('cloud-tools', {
      command: 'npx',
      env: {
        GITHUB_PAT: 'github_pat_11ABCDEFG0123456789_examplevalue',
        GITLAB_PAT: 'glpat-abcdefghij123456789-',
        AWS_ACCESS_KEY_ID: 'AKIAIOSFODNN7EXAMPLE',
        AWS_TEMP_KEY_ID: 'ASIAIOSFODNN7EXAMPLE',
        GH_LABEL: 'github_pat_short',
        GL_LABEL: 'glpat-dev',
        REGION: 'ASIA',
        AWS_REGION: 'ap-southeast-1',
        SHORT_KEY: 'AKIA123',
        NODE_ENV: 'production'
      }
    })

    expect(summary.status).toBe('enabled')
    expect(summary.env).toEqual({
      GITHUB_PAT: '••••••••',
      GITLAB_PAT: '••••••••',
      AWS_ACCESS_KEY_ID: '••••••••',
      AWS_TEMP_KEY_ID: '••••••••',
      GH_LABEL: 'github_pat_short',
      GL_LABEL: 'glpat-dev',
      REGION: 'ASIA',
      AWS_REGION: 'ap-southeast-1',
      SHORT_KEY: 'AKIA123',
      NODE_ENV: 'production'
    })
  })

  it('masks Google and Gemini API keys even under non-secret env key names', () => {
    const googleKey = ['AIza', 'SyA1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q'].join('')
    const summary = summarizeMcpServer('gemini-tools', {
      command: 'npx',
      env: {
        GEMINI_KEY: googleKey,
        MAPS_ENDPOINT: `https://maps.googleapis.com/maps/api/place?key=${googleKey}`,
        SHORT_PREFIX: 'AIzaSyShort123',
        EMBEDDED_PREFIX: `prefix_${googleKey}`,
        TOO_LONG: `${googleKey}X`,
        GEMINI_MODEL: 'gemini-2.5-pro'
      }
    })

    expect(summary.status).toBe('enabled')
    expect(summary.env).toEqual({
      GEMINI_KEY: '••••••••',
      MAPS_ENDPOINT: '••••••••',
      SHORT_PREFIX: 'AIzaSyShort123',
      EMBEDDED_PREFIX: `prefix_${googleKey}`,
      TOO_LONG: `${googleKey}X`,
      GEMINI_MODEL: 'gemini-2.5-pro'
    })
  })
})
