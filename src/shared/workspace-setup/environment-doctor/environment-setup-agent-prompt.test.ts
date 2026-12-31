import { describe, expect, it } from 'vitest'
import { buildEnvironmentSetupAgentPrompt } from './environment-setup-agent-prompt'

const anthropicKey = ['sk-ant', 'api03', 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcd'].join('-')
const openaiKey = ['sk', 'proj', 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789'].join('-')
const githubPat = ['ghp', 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8'].join('_')
const googleKey = ['AIza', 'SyAbCdEfGhIjKlMnOpQrStUvWxYz0123456'].join('')
const awsKey = ['AKIA', 'IOSFODNN7EXAMPLE'].join('')
const awsStsKey = ['ASIA', 'IOSFODNN7EXAMPLE'].join('')
const jwtToken = [
  'eyJhbGciOiJIUzI1NiJ9',
  'eyJzdWIiOiJ1c2VyLTEyMyJ9',
  'SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c'
].join('.')
const pemBlock = [
  '-----BEGIN PRIVATE KEY-----',
  'MIIEvQIBADANBgkqhkiG9w0BAQEFAASC',
  '-----END PRIVATE KEY-----'
].join('\n')

describe('buildEnvironmentSetupAgentPrompt', () => {
  it('redacts bare provider tokens, JWTs, PEM keys, and standalone Bearer values', () => {
    const prompt = buildEnvironmentSetupAgentPrompt({
      recipeId: 'dev-vm',
      failure: {
        step: 'Provision VM',
        error: `anthropic rejected ${anthropicKey} with x-api-key: opaque-key-123; failed with Bearer tok_live_abc123`,
        log: [
          `openai=${openaiKey}`,
          `gh auth failed using ${githubPat}`,
          `gemini endpoint rejected ${googleKey}`,
          `aws sts failed for ${awsKey} and ${awsStsKey}`,
          `session ${jwtToken}`,
          pemBlock
        ].join('\n')
      }
    })

    for (const secret of [
      anthropicKey,
      openaiKey,
      githubPat,
      googleKey,
      awsKey,
      awsStsKey,
      jwtToken,
      'MIIEvQIBADANBgkqhkiG9w0BAQEFAASC',
      'tok_live_abc123',
      'opaque-key-123'
    ]) {
      expect(prompt).not.toContain(secret)
    }
    expect(prompt).toContain('[redacted:anthropic-key]')
    expect(prompt).toContain('[redacted:openai-key]')
    expect(prompt).toContain('[redacted:github-token]')
    expect(prompt).toContain('[redacted:google-api-key]')
    expect(prompt).toContain('[redacted:aws-access-key-id]')
    expect(prompt).toContain('[redacted:jwt]')
    expect(prompt).toContain('[redacted:pem]')
  })

  it('preserves header, env assignment, URL, and fence redaction alongside normal logs', () => {
    const prompt = buildEnvironmentSetupAgentPrompt({
      recipeId: 'dev-vm',
      failure: {
        step: 'Run setup',
        error: 'Authorization: Bearer secret-header-val',
        log: [
          'export MY_API_KEY=super-secret-value',
          'git clone https://user:pass@github.com/org/repo.git',
          '```bash',
          'npm ERR! code ELIFECYCLE'
        ].join('\n')
      }
    })

    expect(prompt).toContain('Authorization: Bearer [redacted]')
    expect(prompt).toContain('export MY_API_KEY=[redacted]')
    expect(prompt).toContain('git clone https://github.com/org/repo.git')
    expect(prompt).toContain("'''bash")
    expect(prompt).toContain('npm ERR! code ELIFECYCLE')
    expect(prompt).not.toContain('secret-header-val')
    expect(prompt).not.toContain('super-secret-value')
    expect(prompt).not.toContain('user:pass@')
  })

  it('redacts the whole value when an assignment or header holds more than one word', () => {
    const prompt = buildEnvironmentSetupAgentPrompt({
      failure: {
        step: 'Run setup',
        error: 'Authorization: Bearer 12|header-tail',
        log: [
          `TLS_SECRET=${pemBlock}`,
          'X_TOKEN: Bearer assigned-tail',
          'token_type: bearer\naccess_token: next-line-tail',
          'TOKEN: Bearer password: same-line-tail',
          'TOKEN: Bearer x-api-key: hyphen-name-tail',
          'x-api-key:\npassword: after-unset-key-tail',
          'done'
        ].join('\n')
      }
    })

    expect(prompt).not.toContain('header-tail')
    expect(prompt).not.toContain('MIIEvQIBADANBgkqhkiG9w0BAQEFAASC')
    expect(prompt).not.toContain('assigned-tail')
    expect(prompt).not.toContain('next-line-tail')
    expect(prompt).not.toContain('same-line-tail')
    expect(prompt).not.toContain('hyphen-name-tail')
    expect(prompt).not.toContain('after-unset-key-tail')
    expect(prompt).toContain('done')
  })
})
