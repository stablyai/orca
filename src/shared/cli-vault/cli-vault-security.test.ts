import { describe, expect, it } from 'vitest'
import {
  classifyCliCommand,
  escapeForApprovalDisplay,
  formatCliCommandForApproval
} from './cli-vault-policy'
import { getCliVaultProviderSpec, materializedSubdirForProvider } from './cli-vault-providers'
import { extractSecretsFromCredentialBytes } from './cli-vault-secret-extract'
import { validateCliVaultCustomConfig } from './cli-vault-types'
import {
  buildBubblewrapSandboxCommand,
  buildSeatbeltProfile
} from '../agent-secrets/agent-secret-sandbox'
import {
  isLikelySecretEnvKey,
  matchSecretPathScopeSpecificity,
  scopedSecretBindingKey
} from '../project/secrets/secret-scope-matching'

describe('cli-vault security policy', () => {
  it('blocks secret-exfiltration commands and debug flags across every provider', () => {
    const blocked: [Parameters<typeof classifyCliCommand>[0], string[]][] = [
      ['aws', ['secretsmanager', 'get-secret-value', '--secret-id', 'prod/db']],
      ['aws', ['ssm', 'get-parameter', '--name', '/prod/key', '--with-decryption']],
      ['aws', ['configure', 'export-credentials']],
      ['aws', ['sts', 'get-caller-identity', '--debug']],
      ['gh', ['auth', 'token']],
      ['gh', ['auth', 'status', '--show-token']],
      ['gh', ['secret', 'list']],
      ['gcloud', ['auth', 'print-access-token']],
      ['gcloud', ['secrets', 'versions', 'access', 'latest', '--secret=prod']],
      ['gcloud', ['projects', 'describe', 'bidder-462016', '--verbosity=debug']],
      ['sentry', ['auth', 'token']],
      ['sentry', ['auth', 'status', '--show-token']],
      ['sentry', ['issue', 'list', '--log-level', 'trace']],
      ['twilio', ['profiles:list']],
      ['twilio', ['api:core:messages:list', '-l', 'debug']],
      ['stripe', ['config', '--list']],
      ['eas', ['credentials']],
      ['vercel', ['env', 'pull']],
      ['fly', ['auth', 'token']],
      ['kubectl', ['get', 'secret', 'db-creds']],
      ['kubectl', ['config', 'view']],
      ['docker', ['login']]
    ]

    for (const [provider, args] of blocked) {
      expect(classifyCliCommand(provider, args).kind, `${provider} ${args.join(' ')}`).toBe(
        'denied'
      )
    }
  })

  it('distinguishes verified read-only commands from mutating commands', () => {
    expect(classifyCliCommand('aws', ['sts', 'get-caller-identity']).kind).toBe('readonly')
    expect(
      classifyCliCommand('aws', ['ecs', 'describe-services', '--profile', 'Production']).kind
    ).toBe('readonly')
    expect(
      classifyCliCommand('aws', ['ecs', 'update-service', '--force-new-deployment']).kind
    ).toBe('mutating')

    expect(classifyCliCommand('gh', ['pr', 'view', '55986']).kind).toBe('readonly')
    expect(classifyCliCommand('gh', ['api', 'repos/stablyai/orca/issues/55985']).kind).toBe(
      'readonly'
    )
    expect(
      classifyCliCommand('gh', ['api', 'repos/stablyai/orca/issues', '-X', 'POST', '-f', 'title=x'])
        .kind
    ).toBe('mutating')
    expect(classifyCliCommand('gh', ['pr', 'merge', '123']).kind).toBe('mutating')

    expect(classifyCliCommand('gcloud', ['projects', 'describe', 'bidder-462016']).kind).toBe(
      'readonly'
    )
    expect(
      classifyCliCommand('gcloud', ['services', 'enable', 'walletobjects.googleapis.com']).kind
    ).toBe('mutating')
    expect(
      classifyCliCommand('gcloud', [
        'compute',
        'instances',
        'delete',
        'list',
        '--zone',
        'us-central1-a'
      ]).kind
    ).toBe('mutating')
    expect(
      classifyCliCommand('gcloud', ['compute', 'instances', 'list', '--zone', 'us-central1-a']).kind
    ).toBe('readonly')

    expect(classifyCliCommand('sentry', ['issue', 'list', 'acme/acme-backend']).kind).toBe(
      'readonly'
    )
    expect(classifyCliCommand('sentry', ['project', 'delete', 'acme/test']).kind).toBe('mutating')

    expect(classifyCliCommand('twilio', ['debugger:logs:list']).kind).toBe('readonly')
    expect(classifyCliCommand('twilio', ['api:core:messages:create', '--to', '+1555']).kind).toBe(
      'mutating'
    )
  })

  it('escapes newlines and control characters for unambiguous approval prompts', () => {
    expect(escapeForApprovalDisplay('ok\nfake\\u000a')).toBe('ok\\u000afake\\\\u000a')
    expect(formatCliCommandForApproval('aws', ['North America'])).not.toBe(
      formatCliCommandForApproval('aws', ['North', 'America'])
    )
    expect(formatCliCommandForApproval('aws', ['North America', ''])).toBe('aws "North America" ""')
  })

  it('extracts raw secrets from JSON, YAML, TOML, and binary SQLite credential bundles', () => {
    const fakeAccountSid = ['AC', '0123456789abcdef', 'fedcba9876543210'].join('')
    const fakeApiKey = ['SK', 'abcdef0123456789', '9876543210fedcba'].join('')
    const fakeGhToken = ['gho_', 'AbCdEfGhIjKlMnOpQrStUvWxYz123456'].join('')
    const fakeSentryToken = ['sntrys_', 'abcdef1234567890ABCDEF1234567890'].join('')

    const twilioJson = Buffer.from(
      JSON.stringify({
        profiles: {
          AcmeMain: {
            accountSid: fakeAccountSid,
            apiKey: fakeApiKey,
            apiSecret: 'super-secret-twilio-value-123456'
          }
        }
      })
    )
    const extractedTwilio = extractSecretsFromCredentialBytes(twilioJson)
    expect(extractedTwilio).toContain('super-secret-twilio-value-123456')
    expect(extractedTwilio).toContain(fakeApiKey)

    const ghYaml = Buffer.from(`github.com:\n    oauth_token: ${fakeGhToken}\n`)
    expect(extractSecretsFromCredentialBytes(ghYaml)).toContain(fakeGhToken)

    const binarySqlite = Buffer.concat([
      Buffer.from([0x00, 0x01, 0xff]),
      Buffer.from(fakeSentryToken),
      Buffer.from([0x00])
    ])
    expect(extractSecretsFromCredentialBytes(binarySqlite)).toContain(fakeSentryToken)

    const tomlAndYaml = Buffer.from(
      'token = "abc#12345"\napi_key: yaml-secret-val # inline comment\n'
    )
    const extracted = extractSecretsFromCredentialBytes(tomlAndYaml)
    expect(extracted).toContain('abc#12345')
    expect(extracted).toContain('yaml-secret-val')

    const shortPw = Buffer.from(JSON.stringify({ password: 'pw12' }))
    expect(extractSecretsFromCredentialBytes(shortPw)).toContain('pw12')
  })

  it('builds Linux Bubblewrap and macOS Seatbelt commands hiding every credential path', () => {
    const bwrap = buildBubblewrapSandboxCommand(
      ['claude', '--print'],
      ['/home/alice/.aws', '/home/alice/.twilio-cli'],
      { isolatePid: true }
    )
    expect(bwrap.program).toBe('bwrap')
    expect(bwrap.args).toEqual([
      '--dev-bind',
      '/',
      '/',
      '--unshare-pid',
      '--proc',
      '/proc',
      '--die-with-parent',
      '--tmpfs',
      '/home/alice/.aws',
      '--tmpfs',
      '/home/alice/.twilio-cli',
      '--',
      'claude',
      '--print'
    ])

    const seatbelt = buildSeatbeltProfile(['/Users/alice/.aws', '/Users/alice/dir "quoted"'])
    expect(seatbelt).toContain('(deny file-read* (subpath "/Users/alice/.aws"))')
    expect(seatbelt).toContain('(deny file-read* (subpath "/Users/alice/dir \\"quoted\\""))')
  })

  it('places AWS CLI v2 SSO cache under $HOME/.aws inside ephemeral materialized root', () => {
    expect(materializedSubdirForProvider('aws')).toBe('.aws')
    const env = getCliVaultProviderSpec('aws').buildIsolatedEnv('/dev/shm/orca-test', 'linux')
    expect(env.HOME).toBe('/dev/shm/orca-test')
    expect(env.AWS_CONFIG_FILE).toBe('/dev/shm/orca-test/.aws/config')
    expect(env.AWS_SSO_CACHE_DIR).toBe('/dev/shm/orca-test/.aws/sso/cache')
  })

  it('rejects shell/utility binaries and path traversal in custom CLI configs', () => {
    expect(
      validateCliVaultCustomConfig({ binary: 'bash', nativePath: '.config/foo' })
    ).not.toBeNull()
    expect(
      validateCliVaultCustomConfig({ binary: 'python3', nativePath: '.config/foo' })
    ).not.toBeNull()
    expect(
      validateCliVaultCustomConfig({ binary: '/usr/bin/doppler', nativePath: '.config/doppler' })
    ).not.toBeNull()
    expect(
      validateCliVaultCustomConfig({ binary: 'doppler', nativePath: '../etc/passwd' })
    ).not.toBeNull()
    expect(
      validateCliVaultCustomConfig({
        binary: 'doppler',
        nativePath: '.config/doppler',
        configEnvVar: 'DOPPLER_CONFIG_DIR',
        readonlySubcommands: ['projects', 'configs'],
        deniedSubcommands: ['secrets download']
      })
    ).toBeNull()

    const customCfg = {
      binary: 'doppler',
      nativePath: '.config/doppler',
      readonlySubcommands: ['projects'],
      deniedSubcommands: ['secrets download']
    }
    expect(classifyCliCommand('custom', ['secrets', 'download'], customCfg).kind).toBe('denied')
    expect(classifyCliCommand('custom', ['token'], customCfg).kind).toBe('denied')
    expect(classifyCliCommand('custom', ['projects'], customCfg).kind).toBe('readonly')
    expect(classifyCliCommand('custom', ['run', '--', 'npm', 'start'], customCfg).kind).toBe(
      'mutating'
    )
  })

  it('matches folder secret scopes by path specificity and classifies secret keys', () => {
    expect(scopedSecretBindingKey('DATABASE_URL')).toBe('DATABASE_URL')
    expect(scopedSecretBindingKey('DATABASE_URL', './acme-backend/')).toBe(
      'acme-backend::DATABASE_URL'
    )
    expect(
      matchSecretPathScopeSpecificity(
        '/home/alice/repos/acme-repos/acme-backend/src',
        'acme-backend',
        ['/home/alice/repos/acme-repos']
      )
    ).toBe(1)
    expect(
      matchSecretPathScopeSpecificity(
        '/home/alice/repos/acme-repos/acme-frontend',
        'acme-backend',
        ['/home/alice/repos/acme-repos']
      )
    ).toBe(-1)
    expect(isLikelySecretEnvKey('DATABASE_URL')).toBe(true)
    expect(isLikelySecretEnvKey('STRIPE_SECRET_KEY')).toBe(true)
    expect(isLikelySecretEnvKey('PORT')).toBe(false)
    expect(isLikelySecretEnvKey('NODE_ENV')).toBe(false)
  })
})
