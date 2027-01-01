import { describe, expect, it } from 'vitest'
import { dictationVocabulary, normalizeDictationTerms } from './dictation-dictionary'
import { createDictationDictionary } from './dictation-term-spelling'
import {
  extractConversationIdentifiers,
  extractWorkspaceIdentifiers,
  generateSpokenAliases,
  isSensitiveOrExcludedPath
} from './dictation-symbol-extractor'
import {
  buildDictationVocabularyEntries,
  mergeDictationTermsWithWorkspaceVocabulary
} from './dictation-vocabulary-merge'

describe('generateSpokenAliases', () => {
  it('generates normalized spoken aliases for PascalCase, camelCase, snake_case, SCREAMING_SNAKE_CASE, kebab-case, and acronyms', () => {
    expect(generateSpokenAliases('PitchLimit')).toEqual(['pitch limit'])
    expect(generateSpokenAliases('pitch_limit')).toEqual(['pitch limit'])
    expect(generateSpokenAliases('PITCH_LIMIT')).toEqual(['pitch limit'])
    expect(generateSpokenAliases('pitch-limit')).toEqual(['pitch limit'])
    expect(generateSpokenAliases('HTTPServer')).toEqual(['http server'])
    expect(generateSpokenAliases('XMLHttpRequest')).toEqual(['xml http request'])
    expect(generateSpokenAliases('useAudioCapture')).toEqual(['use audio capture'])
  })

  it('omits redundant single-word lowercase aliases', () => {
    expect(generateSpokenAliases('Supabase')).toEqual([])
    expect(generateSpokenAliases('voltip')).toEqual([])
  })
})

describe('extractWorkspaceIdentifiers', () => {
  it('extracts multi-word code identifiers and counts occurrences', () => {
    const source = `
      export interface PitchLimitConfig {
        readonly pitch_limit: number
        readonly maxRetryCount: number
      }
      const HTTPServer = createServer({ dictation-vocabulary: true })
      const PITCH_LIMIT = 42
    `
    const counts = extractWorkspaceIdentifiers(source)
    expect(counts.get('PitchLimitConfig')).toBeGreaterThanOrEqual(1)
    expect(counts.get('pitch_limit')).toBeGreaterThanOrEqual(1)
    expect(counts.get('maxRetryCount')).toBeGreaterThanOrEqual(1)
    expect(counts.get('HTTPServer')).toBeGreaterThanOrEqual(1)
    expect(counts.get('dictation-vocabulary')).toBeGreaterThanOrEqual(1)
    expect(counts.get('PITCH_LIMIT')).toBeGreaterThanOrEqual(1)
  })

  it('filters out language keywords, short tokens, numbers, URLs, UUIDs, hex hashes, JWTs, and API key patterns', () => {
    const fakeOpenAiKey = ['sk', 'proj', 'abc123DEF456ghi789JKL012mno345'].join('-')
    const fakeGhToken = ['ghp', '1234567890abcdefghijklmnopqrstuvwxyz'].join('_')
    const fakeAwsKey = ['AKIA', 'IOSFODNN7EXAMPLE'].join('')
    const fakeSlackToken = ['xoxb', '123456789012', '1234567890123', 'abcdefghijklmno'].join('-')
    const source = `
      const id = 123456
      const ok = true
      const url = "https://api.example.com/v1/pitch_limit/secret_token"
      const email = "user_name@example.com"
      const uuid = "550e8400-e29b-41d4-a716-446655440000"
      const sha = "deadbeefcafebabe0123456789abcdef"
      const jwt = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U"
      const openaiKey = "${fakeOpenAiKey}"
      const ghToken = "${fakeGhToken}"
      const awsKey = "${fakeAwsKey}"
      const slackToken = "${fakeSlackToken}"
      export async function PitchLimit() { return undefined }
    `
    const counts = extractWorkspaceIdentifiers(source)
    expect(counts.has('PitchLimit')).toBe(true)
    for (const forbidden of [
      'id',
      'ok',
      '123456',
      'true',
      'const',
      'export',
      'async',
      'function',
      'return',
      'undefined',
      '550e8400-e29b-41d4-a716-446655440000',
      'deadbeefcafebabe0123456789abcdef',
      'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9',
      fakeOpenAiKey,
      fakeGhToken,
      fakeAwsKey,
      fakeSlackToken,
      'secret_token',
      'user_name'
    ]) {
      expect(counts.has(forbidden), `expected "${forbidden}" to be excluded`).toBe(false)
    }
  })

  it('excludes string literals, Python prefixed/triple-quoted strings, and annotated sensitive assignments', () => {
    const source = [
      'const databasePassword = "WinterIsComing"',
      "const secretPhrase = 'AutumnLeavesFall'",
      'const greeting = `HiddenTemplateValue ${PitchLimit}`',
      'api_secret: SuperSecretPhrase',
      'password = MyUnquotedSecret',
      'password: LeakedBeforeEquals=SecretVal',
      'secret: FooBarSecret=BazQuxSecret',
      'token: BaseSixtyFourVal==',
      "databasePassword: Optional[str] = r'MyRawSecret'",
      'databasePassword: Optional[str] = f"TopSecretToken"',
      'const databasePassword: string = "HiddenPassphrase"',
      "let api_token?: string = 'OptionalSecretVal'",
      "secret_val = rb'''TripleSecretToken'''",
      'class WorkspaceIndexer:',
      '  def parse_audio_frame(): pass'
    ].join('\n')
    const counts = extractWorkspaceIdentifiers(source)
    expect(counts.has('databasePassword')).toBe(true)
    expect(counts.has('PitchLimit')).toBe(true)
    expect(counts.has('WorkspaceIndexer')).toBe(true)
    expect(counts.has('parse_audio_frame')).toBe(true)
    for (const forbidden of [
      'WinterIsComing',
      'AutumnLeavesFall',
      'HiddenTemplateValue',
      'SuperSecretPhrase',
      'MyUnquotedSecret',
      'LeakedBeforeEquals',
      'SecretVal',
      'FooBarSecret',
      'BazQuxSecret',
      'BaseSixtyFourVal',
      'MyRawSecret',
      'TopSecretToken',
      'HiddenPassphrase',
      'OptionalSecretVal',
      'TripleSecretToken'
    ]) {
      expect(counts.has(forbidden), `expected "${forbidden}" to be excluded`).toBe(false)
    }
  })

  it('ignores comment delimiters before entering string or template state', () => {
    const backtickComment = '// The ` character starts a template.\nexport const PitchLimit = 1\n'
    const blockComment = '/* Contains ` and " quotes */\nexport const AudioBuffer = 1\n'
    const unclosedDoubleComment = '// "unclosed double quote\nexport const WorkspaceScanner = 1\n'

    expect(extractWorkspaceIdentifiers(backtickComment).has('PitchLimit')).toBe(true)
    expect(extractWorkspaceIdentifiers(backtickComment, 'src/audio.ts').has('PitchLimit')).toBe(
      true
    )
    expect(extractWorkspaceIdentifiers(blockComment).has('AudioBuffer')).toBe(true)
    expect(extractWorkspaceIdentifiers(unclosedDoubleComment).has('WorkspaceScanner')).toBe(true)
  })

  it('preserves Python floor division while applying language-aware comment rules', () => {
    const pyFloorDiv = 'pitch_limit = frame_count // audio_buffer\n'
    const extlessCounts = extractWorkspaceIdentifiers(pyFloorDiv)
    expect(extlessCounts.has('pitch_limit')).toBe(true)
    expect(extlessCounts.has('frame_count')).toBe(true)
    expect(extlessCounts.has('audio_buffer')).toBe(true)

    const pySource = [
      '# The ` backtick and " quote inside a Python comment',
      'pitch_limit = (',
      '  frame_count',
      '  // audio_buffer',
      ')',
      'def calc_pitch(): return pitch_limit'
    ].join('\n')
    const pyCounts = extractWorkspaceIdentifiers(pySource, 'src/audio.py')
    expect(pyCounts.has('frame_count')).toBe(true)
    expect(pyCounts.has('audio_buffer')).toBe(true)
    expect(pyCounts.has('calc_pitch')).toBe(true)

    const sqlBlock = '/* ` */\nSELECT PitchLimit FROM AudioBuffer;\n'
    const sqlCounts = extractWorkspaceIdentifiers(sqlBlock, 'queries/audio.sql')
    expect(sqlCounts.has('PitchLimit')).toBe(true)
    expect(sqlCounts.has('AudioBuffer')).toBe(true)

    const sqlDoubleSlash = 'SELECT PitchLimit // AudioBuffer;\n'
    const sqlSlashCounts = extractWorkspaceIdentifiers(sqlDoubleSlash, 'queries/audio.sql')
    expect(sqlSlashCounts.has('PitchLimit')).toBe(true)
    expect(sqlSlashCounts.has('AudioBuffer')).toBe(true)
  })

  it('recognizes JavaScript regex literals before block-comment detection while preserving real comments', () => {
    const charClassRegex = 'const delimiter = /[/*]/;\nexport const PitchLimit = 1;\n'
    const escapedRegex = 'const pattern = /foo\\/\\*bar/gi;\nexport const AudioBuffer = 1;\n'
    const divisionThenComment =
      "const ratio = totalCount / divisor; /* block comment with 'quote' and `backtick` */\nexport const SpeechEngine = 1;\n"
    const keywordRegex = 'return /[/*]/g.test(input)\nexport const DictationCache = 1;\n'
    const memberReturnDiv = 'const ratio = stats.return / totalCount / bufferSize\n'
    const optionalMemberReturnDiv = 'const ratio = stats?.return / totalCount / bufferSize\n'
    const postfixIncDiv = 'const ratio = frameCount++ / totalCount / bufferSize\n'
    const postfixDecDiv = 'const ratio = frameCount-- / totalCount / bufferSize\n'
    const memberReturnBlockComment = 'const ratio = stats.return / divisor /* CommentBody */\n'

    expect(extractWorkspaceIdentifiers(charClassRegex).has('PitchLimit')).toBe(true)
    expect(extractWorkspaceIdentifiers(charClassRegex, 'src/parser.ts').has('PitchLimit')).toBe(
      true
    )
    expect(extractWorkspaceIdentifiers(escapedRegex, 'src/parser.js').has('AudioBuffer')).toBe(true)
    const divCounts = extractWorkspaceIdentifiers(divisionThenComment, 'src/math.ts')
    expect(divCounts.has('totalCount')).toBe(true)
    expect(divCounts.has('SpeechEngine')).toBe(true)
    expect(extractWorkspaceIdentifiers(keywordRegex, 'src/cache.ts').has('DictationCache')).toBe(
      true
    )

    for (const source of [memberReturnDiv, optionalMemberReturnDiv, postfixIncDiv, postfixDecDiv]) {
      const counts = extractWorkspaceIdentifiers(source, 'src/metrics.ts')
      expect(counts.has('totalCount'), `expected totalCount in ${source}`).toBe(true)
      expect(counts.has('bufferSize'), `expected bufferSize in ${source}`).toBe(true)
    }
    const commentCounts = extractWorkspaceIdentifiers(memberReturnBlockComment, 'src/metrics.ts')
    expect(commentCounts.has('CommentBody')).toBe(false)
  })

  it('scans pathological repeated sensitive-word sequences and repeated // lines in linear time', () => {
    const probe819 = `${'// '}${'auth.'.repeat(819)}\nconst PitchLimit = 1\n`
    const probe4000 = `${'auth.'.repeat(4000)}\nconst PitchLimit = 1\n`
    const probeRepeatedColon = `${'password: '.repeat(2000)}\nconst PitchLimit = 1\n`
    const probeRepeatedFloorDiv = `${'pitch_limit // '.repeat(4096)}audio_buffer\n`

    const start = performance.now()
    const first = extractWorkspaceIdentifiers(probe819)
    const second = extractWorkspaceIdentifiers(probe4000)
    const third = extractWorkspaceIdentifiers(probeRepeatedColon)
    const fourth = extractWorkspaceIdentifiers(probeRepeatedFloorDiv, 'README.md')
    const elapsedMs = performance.now() - start

    expect(first.has('PitchLimit')).toBe(true)
    expect(second.has('PitchLimit')).toBe(true)
    expect(third.has('PitchLimit')).toBe(true)
    expect(fourth.has('pitch_limit')).toBe(true)
    expect(fourth.has('audio_buffer')).toBe(true)
    expect(elapsedMs).toBeLessThan(100)
  })

  it('strips both complete and truncated unterminated PEM blocks before extracting identifiers', () => {
    const completePem = [
      'const BeforePemSymbol = 1',
      '-----BEGIN PRIVATE KEY-----',
      'CompletePemBody_SecretToken',
      '-----END PRIVATE KEY-----',
      'const AfterPemSymbol = 2'
    ].join('\n')
    const truncatedPem = [
      'const ValidHeaderSymbol = 1',
      '-----BEGIN RSA PRIVATE KEY-----',
      'TruncatedPemBody_LeakedChunk',
      'MoreTruncated_Base64Line'
    ].join('\n')

    const completeCounts = extractWorkspaceIdentifiers(completePem)
    expect(completeCounts.has('BeforePemSymbol')).toBe(true)
    expect(completeCounts.has('AfterPemSymbol')).toBe(true)
    expect(completeCounts.has('CompletePemBody_SecretToken')).toBe(false)

    const truncatedCounts = extractWorkspaceIdentifiers(truncatedPem)
    expect(truncatedCounts.has('ValidHeaderSymbol')).toBe(true)
    expect(truncatedCounts.has('TruncatedPemBody_LeakedChunk')).toBe(false)
    expect(truncatedCounts.has('MoreTruncated_Base64Line')).toBe(false)
  })

  it('does not extract partial identifiers adjacent to $, Unicode letters, or JS ID_Continue characters', () => {
    const source = [
      'const result = db.$queryRaw()',
      'const note = 解析PitchLimit + PitchLimit解析',
      'const accented = queryRaw\u0301',
      'const zwnj = queryRaw\u200c',
      'const zwj = queryRaw\u200d',
      'const ok = db.queryRawSafe()',
      'const good = PitchLimitValue'
    ].join('\n')
    const counts = extractWorkspaceIdentifiers(source)
    expect(counts.has('queryRaw')).toBe(false)
    expect(counts.has('PitchLimit')).toBe(false)
    expect(counts.has('queryRawSafe')).toBe(true)
    expect(counts.has('PitchLimitValue')).toBe(true)
  })
})

describe('extractConversationIdentifiers', () => {
  it('extracts only technical identifier tokens and redacts unquoted, quoted, and annotated sensitive assignments', () => {
    const fakeKey = ['sk', 'proj', 'AbCdEf1234567890GhIjKl'].join('-')
    const counts = extractConversationIdentifiers([
      `Please refactor \`PitchLimit\` and \`pitch_limit\` in the audio pipeline, ignoring ${fakeKey}, password = SecretConversationVal, api_token: AnotherSecretVal, and https://secret.internal/private_route.`,
      '-----BEGIN PRIVATE KEY-----\nLeakedConv_PemPayload',
      '{"password": "WinterIsComing"}',
      '{"password": "Secret,WithComma", "WorkspaceRouter": "ok"}',
      "{'api_key': 'SuperSecretToken', 'audio_buffer': 'ok'}",
      'password: UnquotedPitchLimit=SecretVal',
      'secret: FooBarSecret=BazQuxSecret',
      'token: BaseSixtyFourVal==',
      "databasePassword: Optional[str] = r'MyAnnotatedSecret'",
      'databasePassword: Optional[str] = f"TopAnnotatedToken"'
    ])
    expect(counts.has('PitchLimit')).toBe(true)
    expect(counts.has('pitch_limit')).toBe(true)
    expect(counts.has('WorkspaceRouter')).toBe(true)
    expect(counts.has('audio_buffer')).toBe(true)
    for (const forbidden of [
      'Please',
      'refactor',
      'pipeline',
      'private_route',
      fakeKey,
      'SecretConversationVal',
      'AnotherSecretVal',
      'LeakedConv_PemPayload',
      'WinterIsComing',
      'Secret',
      'WithComma',
      'SuperSecretToken',
      'UnquotedPitchLimit',
      'SecretVal',
      'FooBarSecret',
      'BazQuxSecret',
      'BaseSixtyFourVal',
      'MyAnnotatedSecret',
      'TopAnnotatedToken'
    ]) {
      expect(counts.has(forbidden), `expected "${forbidden}" to be excluded`).toBe(false)
    }
  })
})

describe('isSensitiveOrExcludedPath', () => {
  it('blocks secret, credential, key, env, lock, binary, and ignored build/vendor paths', () => {
    for (const blocked of [
      '.env',
      '.env.local',
      'config/.env.production',
      'certs/server.pem',
      'tls/private.key',
      'keys/cert.p12',
      'keys/cert.pfx',
      'keys/trust.jks',
      'config/app_secret.ts',
      'config/credentials.json',
      '.ssh/id_rsa',
      '.ssh/id_ed25519',
      '.npmrc',
      '.netrc',
      'auth.json',
      'node_modules/foo/index.ts',
      '.git/HEAD',
      'dist/bundle.js',
      'build/output.js',
      'target/debug/app.rs',
      '.venv/lib/mod.py',
      'assets/logo.png',
      'package-lock.json'
    ]) {
      expect(isSensitiveOrExcludedPath(blocked), `expected "${blocked}" to be blocked`).toBe(true)
    }

    for (const allowed of [
      'src/audio/PitchLimit.ts',
      'packages/core/pitch_limit.py',
      'cmd/http_server.go',
      'README.md'
    ]) {
      expect(isSensitiveOrExcludedPath(allowed), `expected "${allowed}" to be allowed`).toBe(false)
    }
  })
})

describe('buildDictationVocabularyEntries and manual override priority', () => {
  it('gives manually defined spellings strict precedence over conflicting inferred workspace symbols', () => {
    const entries = buildDictationVocabularyEntries({
      manualTerms: [
        { term: 'CustomPitch', heardAs: 'pitch limit' },
        { term: 'Orca', heardAs: 'orka' }
      ],
      workspaceCandidates: [
        { term: 'PitchLimit', score: 100 },
        { term: 'pitch_limit', score: 90 },
        { term: 'AudioPipeline', score: 50 }
      ],
      limit: 50
    })

    expect(entries).toEqual([
      { term: 'CustomPitch', aliases: ['pitch limit', 'custom pitch'], source: 'manual' },
      { term: 'Orca', aliases: ['orka'], source: 'manual' },
      { term: 'AudioPipeline', aliases: ['audio pipeline'], source: 'workspace' }
    ])
  })

  it('drops inferred alternative casing/separator variants when a manual term defines the same spoken form', () => {
    const entries = buildDictationVocabularyEntries({
      manualTerms: [{ term: 'PitchLimit' }],
      workspaceCandidates: [
        { term: 'pitch_limit', score: 100 },
        { term: 'PITCH_LIMIT', score: 90 },
        { term: 'HTTPServer', score: 40 }
      ],
      limit: 50
    })

    expect(entries).toEqual([
      { term: 'PitchLimit', aliases: ['pitch limit'], source: 'manual' },
      { term: 'HTTPServer', aliases: ['http server'], source: 'workspace' }
    ])
  })

  it('resolves workspace collisions deterministically in favor of higher-priority candidates and respects limit', () => {
    const entries = buildDictationVocabularyEntries({
      manualTerms: [{ term: 'ManualOne' }],
      workspaceCandidates: [
        { term: 'pitch_limit', score: 20 },
        { term: 'PitchLimit', score: 80 },
        { term: 'AudioBuffer', score: 60 },
        { term: 'ZebraWorker', score: 10 }
      ],
      limit: 3
    })

    expect(entries).toEqual([
      { term: 'ManualOne', aliases: ['manual one'], source: 'manual' },
      { term: 'PitchLimit', aliases: ['pitch limit'], source: 'workspace' },
      { term: 'AudioBuffer', aliases: ['audio buffer'], source: 'workspace' }
    ])
  })

  it('integrates with built-in dictation spelling replacement while keeping manual priority', () => {
    const camelProjectTerms = mergeDictationTermsWithWorkspaceVocabulary(
      [],
      [{ term: 'PitchLimit', aliases: ['pitch limit'], source: 'workspace' }]
    )
    const snakeProjectTerms = mergeDictationTermsWithWorkspaceVocabulary(
      [],
      [{ term: 'pitch_limit', aliases: ['pitch limit'], source: 'workspace' }]
    )
    const manualOverrideTerms = mergeDictationTermsWithWorkspaceVocabulary(
      [{ term: 'CustomPitch', heardAs: 'pitch limit' }],
      [{ term: 'PitchLimit', aliases: ['pitch limit'], source: 'workspace' }]
    )

    expect(createDictationDictionary(camelProjectTerms)?.('update pitch limit now')).toBe(
      'update PitchLimit now'
    )
    expect(createDictationDictionary(snakeProjectTerms)?.('update pitch limit now')).toBe(
      'update pitch_limit now'
    )
    expect(createDictationDictionary(manualOverrideTerms)?.('update pitch limit now')).toBe(
      'update CustomPitch now'
    )
    expect(dictationVocabulary(manualOverrideTerms)).toContain('CustomPitch')
    expect(dictationVocabulary(manualOverrideTerms)).not.toContain('PitchLimit')
  })

  it('preserves workspace hint flags through normalizeDictationTerms without triggering near-miss rewrites', () => {
    const normalized = normalizeDictationTerms([
      { term: 'SupaBase', heardAs: 'supa base', hint: true },
      { term: 'Orca', heardAs: 'orka' }
    ])
    expect(normalized).toEqual([
      { term: 'SupaBase', heardAs: 'supa base', hint: true },
      { term: 'Orca', heardAs: 'orka' }
    ])

    const rewrite = createDictationDictionary(normalized, ['en'])
    expect(rewrite?.('use supa base here')).toBe('use SupaBase here')
    expect(rewrite?.('Use Superbase here.')).toBe('Use Superbase here.')
  })
})
