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
        GEMINI_MODEL: 'gemini-2.5-pro'
      }
    })

    expect(summary.status).toBe('enabled')
    expect(summary.env).toEqual({
      GEMINI_KEY: '••••••••',
      MAPS_ENDPOINT: '••••••••',
      GEMINI_MODEL: 'gemini-2.5-pro'
    })
  })

  it('masks xAI (Grok) API keys without touching lookalikes', () => {
    const key40 = ['xai', 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8s9T0'].join('-')
    const key80 = ['xai', 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8s9T0'.repeat(2)].join('-')
    const summary = summarizeMcpServer('grok-tools', {
      command: 'npx',
      env: {
        XAI_KEY: key40,
        GROK_CONFIG: `endpoint=https://api.x.ai/v1 key=${key80}`,
        GROK_PACKAGE: '@xai-official/grok',
        GROK_HEADER: 'xai-grok-cli',
        SHORT_XAI: 'xai-short123',
        PREFIXED_XAI: `my${key40}`,
        SUFFIXED_XAI: `${key40}-suffix`,
        GROK_MODEL: 'grok-4'
      }
    })

    expect(summary.status).toBe('enabled')
    expect(summary.env).toEqual({
      XAI_KEY: '••••••••',
      GROK_CONFIG: '••••••••',
      GROK_PACKAGE: '@xai-official/grok',
      GROK_HEADER: 'xai-grok-cli',
      SHORT_XAI: 'xai-short123',
      PREFIXED_XAI: `my${key40}`,
      SUFFIXED_XAI: `${key40}-suffix`,
      GROK_MODEL: 'grok-4'
    })
  })
})
