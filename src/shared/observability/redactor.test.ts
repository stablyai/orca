import { describe, it, expect } from 'vitest'
import { redactProviderTokens, redactSpan, redactString, redactValue } from './redactor'

describe('redactor — labeled key-value', () => {
  it.each([
    {
      name: 'compound OAuth names and ordinary quoted escapes',
      text: String.raw`{"refresh_token":"synthetic-refresh","accessToken":"synthetic-access","client_secret":"synthetic-client","token":"synthetic-token\"private-suffix","max_tokens":42,"token_count":3,"tokenCount":4,"cause":"harness unavailable"}`,
      secrets: ['synthetic-refresh', 'synthetic-access', 'synthetic-client', 'private-suffix'],
      keep: ['"max_tokens":42', '"token_count":3', '"tokenCount":4', 'harness unavailable']
    },
    {
      name: 'one serialization layer of quoted labels and values',
      text: String.raw`body: {\"token\":\"synthetic-token\\\"private-suffix\",\"refresh_token\":\"synthetic-escaped\"} harness unavailable`,
      secrets: ['synthetic-token', 'private-suffix', 'synthetic-escaped'],
      keep: ['body:', 'harness unavailable']
    },
    {
      name: 'unterminated quoted values',
      text: 'refresh_token="synthetic with private spaces\nharness unavailable tokenCount=4',
      secrets: ['synthetic', 'private spaces'],
      keep: ['harness unavailable tokenCount=4']
    },
    {
      name: 'short password aliases in inline assignments and JSON',
      text: 'connect DB_PASS=synthetic-pass DB_PASSWD=synthetic-passwd MYSQL_PWD=synthetic-pwd {"DB_PASS":"synthetic-json"} then retry',
      secrets: ['synthetic-pass', 'synthetic-passwd', 'synthetic-pwd', 'synthetic-json'],
      keep: ['connect', 'then retry']
    },
    {
      name: 'complete authorization schemes and standalone Bearer',
      text: 'denied Authorization: Basic c3ludGhldGlj next Authorization=Token synthetic-token next Bearer opaque~+/=; harness unavailable; token expired',
      secrets: ['c3ludGhldGlj', 'synthetic-token', 'opaque~+/='],
      keep: ['denied', 'harness unavailable', 'token expired']
    },
    {
      name: 'AWS secret access keys and passphrases',
      text: 'sts {"SecretAccessKey":"synthetic/aws+secret","Expiration":"soon"} then export AWS_SECRET_ACCESS_KEY="synthetic/exported" and gpg --passphrase=synthetic-phrase passphrase_file: /run/secrets/gpg key_passphrase: synthetic-yaml',
      secrets: ['synthetic/aws+secret', 'synthetic/exported', 'synthetic-phrase', 'synthetic-yaml'],
      keep: ['"Expiration":"soon"', 'then export', 'passphrase_file: /run/secrets/gpg']
    }
  ])('redacts $name without losing evidence', ({ text, secrets, keep }) => {
    const out = redactString(text)
    for (const secret of secrets) {
      expect(out).not.toContain(secret)
    }
    for (const evidence of keep) {
      expect(out).toContain(evidence)
    }
  })

  it.each([
    ['DB_PASS: Authorization: Basic abc123==', 'DB_PASS: [redacted:labeled-kv]'],
    ['x DB_PASS: password: "hunter2 two"', 'x DB_PASS: [redacted:labeled-kv]'],
    ['NOTE="first secret\nsecond DB_PASS=x"', 'NOTE=[redacted:env-value]'],
    ['second pass: password: "hunter2 two"', 'second pass: [redacted:labeled-kv]'],
    ['pwd: Authorization: Basic abc123==', 'pwd: [redacted:labeled-kv]']
  ])('hides the whole secret behind a short password label %#', (input, expected) => {
    expect(redactString(input)).toBe(expected)
    expect(redactString(expected)).toBe(expected)
  })

  it.each([
    'tests pass: 5 fail: 2',
    'first pass: 12 ok',
    'pwd: /work/app not found',
    'in PWD=/work/app OLDPWD=/home',
    'render-pass=3 first_pass=4 old_pwd=/work',
    'cat: /etc/passwd: Permission denied'
  ])('keeps ordinary words readable: %s', (text) => {
    expect(redactString(text)).toBe(text)
  })

  it.each([
    [
      'GITHUB_TOKEN=\nCLIENT_SECRET="my top secret phrase"',
      'GITHUB_TOKEN=\nCLIENT_SECRET=[redacted:env-value]'
    ],
    [
      'GITHUB_TOKEN=\r\nCLIENT_SECRET="my top secret phrase"',
      'GITHUB_TOKEN=\r\nCLIENT_SECRET=[redacted:env-value]'
    ],
    [
      'API_KEY=\nAUTH_TOKEN=Bearer my_opaque_secret_12345',
      'API_KEY=\nAUTH_TOKEN=[redacted:env-value]'
    ],
    [
      'API_KEY=\nDATABASE_URL="postgres://internal secret words"',
      'API_KEY=\nDATABASE_URL=[redacted:env-value]'
    ],
    [
      'request client_token=\n  auth_token="my top secret phrase"',
      'request client_token=\n  auth_token="[redacted:labeled-kv]"'
    ],
    ['token:\n  db_passwd: "my secret words"', 'token:\n  db_passwd: "[redacted:labeled-kv]"'],
    ['token:\nBearer "my private words"', '[redacted:labeled-kv]'],
    ['token:\nBearer password="my private words"', '[redacted:labeled-kv]'],
    ['Authorization: Basic\nQUJDREU=\nError: failed', '[redacted:labeled-kv]\nError: failed'],
    ['Authorization: Bearer\nshort-key\nnext detail', '[redacted:labeled-kv]\nnext detail'],
    [
      'token:\nCLIENT_SECRET=\\"first private\nsecond private\\" status=401',
      'token:\nCLIENT_SECRET=[redacted:env-value] status=401'
    ],
    ['token:\nCLIENT_SECRET="private_TOKEN="', 'token:\nCLIENT_SECRET=[redacted:env-value]'],
    [
      'token:\npassword="first private, token="second private" status=401',
      'token:\npassword="[redacted:labeled-kv]", [redacted:labeled-kv] status=401'
    ],
    ['token:\nToken ="my private words"', 'token:\n[redacted:labeled-kv]'],
    ['token:\nBearer : "my private words"', 'token:\n[redacted:labeled-kv]'],
    ['token:\nBEARER =first second=private', 'token:\nBEARER=[redacted:env-value]'],
    [
      'token:\nBearer ="my private words" status=401',
      'token:\nBearer="[redacted:labeled-kv]" status=401'
    ],
    ['token:\nconfig: Bearer\nprivateCredential42', '[redacted:labeled-kv]'],
    ['token:\nAPI_KEY=Basic\r\n"my private words"', '[redacted:labeled-kv]'],
    ['token:\nconfig: Bearer\nDOMException: denied', '[redacted:labeled-kv]\nDOMException: denied'],
    ['token:\nFOO=\nTypeError: failed', '[redacted:labeled-kv]\nTypeError: failed'],
    ['token:\nQUJDREU=\nError: failed', '[redacted:labeled-kv]\nError: failed'],
    ['password:\nDATABASE_URL=\nError: ECONNREFUSED', '[redacted:labeled-kv]\nError: ECONNREFUSED'],
    ['token:\nconfig: password="my private words"', '[redacted:labeled-kv]'],
    ['token:\nconfig: Bearer password="my private words"', '[redacted:labeled-kv]'],
    ['CLIENT_SECRET=first second=private', 'CLIENT_SECRET=[redacted:env-value]'],
    ['CLIENT_SECRET=Bearer "one two" second=private', 'CLIENT_SECRET=[redacted:env-value]'],
    ['CLIENT_SECRET=TOKEN="one two" second=private', 'CLIENT_SECRET=[redacted:env-value]'],
    ['CLIENT_SECRET=="one two" second=private', 'CLIENT_SECRET=[redacted:env-value]'],
    ['DATABASE_URL="Bearer opaque" status=401', 'DATABASE_URL=[redacted:env-value] status=401'],
    ['GITHUB_TOKEN=   \nError: ECONNREFUSED', 'GITHUB_TOKEN=   \nError: ECONNREFUSED'],
    ['password=\nERROR: connection refused', 'password=\nERROR: connection refused'],
    ['token:\nerror: request failed', 'token:\nerror: request failed'],
    [
      'Error: missing token:\n  at async checkAuth (/app/auth.ts:12)',
      'Error: missing token:\n  at async checkAuth (/app/auth.ts:12)'
    ],
    [
      'token:\nAPI_KEY="my private words" status=401',
      'token:\nAPI_KEY=[redacted:env-value] status=401'
    ],
    [
      'token:\nDB_PASSWORD="first" status=401 DATABASE_URL="internal secret words"',
      'token:\nDB_PASSWORD=[redacted:env-value]'
    ],
    ['token:\n  DATABASE_URL=\n  "my private words"', '[redacted:labeled-kv]'],
    ['token:\n  CLIENT_SECRET="first\nsecond"', 'token:\nCLIENT_SECRET=[redacted:env-value]'],
    ['token:\n  TOKEN=Bearer opaque, more=yes', 'token:\nTOKEN=[redacted:env-value] more=yes'],
    ['token:\npassword: hunter2', 'token:\n[redacted:labeled-kv]'],
    ['token:\npassword:\n  "my private words"', 'token:\n[redacted:labeled-kv]'],
    [
      'token:\n  "token": "my secret words", "keep": 1',
      'token:\n  "token": "[redacted:labeled-kv]", "keep": 1'
    ],
    ['{"refresh_token":\n "my value"}', '{"refresh_token":\n "[redacted:labeled-kv]"}'],
    ['password:\n  hunter2abc', '[redacted:labeled-kv]'],
    ['token:\r\n  "my secret words"', '[redacted:labeled-kv]'],
    ['token:\n  QUJDREVG==', '[redacted:labeled-kv]'],
    ['password:\n  user:hunter2', '[redacted:labeled-kv]'],
    ['password:\n  "secret=hunter two three"', '[redacted:labeled-kv]']
  ])('redacts the line after an empty credential label %#', (input, expected) => {
    expect(redactString(input)).toBe(expected)
    expect(redactString(expected)).toBe(expected)
  })
})

describe('redactor — complete credential spans', () => {
  it.each([
    {
      name: 'unquoted, bare and adjacent complete private keys',
      text: 'private_key: -----BEGIN PRIVATE KEY-----\nsynthetic-private-body\n-----END PRIVATE KEY-----\nbetween evidence\nsecret: -----BEGIN RSA PRIVATE KEY-----\nsynthetic-bare-body\n-----END RSA PRIVATE KEY-----\n-----BEGIN PRIVATE KEY-----\nsynthetic-unlabelled-body\n-----END PRIVATE KEY-----\nharness evidence',
      secrets: ['synthetic-private-body', 'synthetic-bare-body', 'synthetic-unlabelled-body'],
      keep: ['between evidence', 'harness evidence']
    },
    {
      name: 'Node inspect concatenation',
      text: String.raw`{ secretKey: '-----BEGIN PRIVATE KEY-----\n' +
  'synthetic-inspect-body\n' +
  '-----END PRIVATE KEY-----\n', cause: 'harness evidence' }`,
      secrets: ['synthetic-inspect-body'],
      keep: ['harness evidence']
    },
    {
      name: 'a quoted key with actual line breaks',
      text: '{"privateKey":"-----BEGIN RSA PRIVATE KEY-----\nsynthetic-quoted-body\n-----END RSA PRIVATE KEY-----","cause":"harness evidence"}',
      secrets: ['synthetic-quoted-body'],
      keep: ['harness evidence']
    },
    {
      name: 'an AWS secret nested in an outer assignment',
      text: 'harness evidence token: aws_secret_access_key=\nAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA next evidence',
      secrets: ['AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'],
      keep: ['harness evidence', 'next evidence']
    }
  ])('removes $name without losing surrounding evidence', ({ text, secrets, keep }) => {
    const out = redactString(text)
    for (const secret of secrets) {
      expect(out).not.toContain(secret)
    }
    for (const evidence of keep) {
      expect(out).toContain(evidence)
    }
  })

  it('removes an unfinished private key through the actual input end', () => {
    const out = redactString(
      'harness evidence private_key: -----BEGIN PRIVATE KEY-----\nsynthetic-unfinished-body\nsynthetic-final-line\n'
    )
    expect(out).toBe('harness evidence private_key: [redacted:labeled-kv]')
  })
})

describe('redactor — JSON web tokens', () => {
  // The token shape the scan must keep matching exactly.
  const JWT_SHAPE = /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g

  it('matches the same spans as the token shape', () => {
    // No ':', '=' or labels in this alphabet, so only the token rule can change the text.
    const alphabet = ['eyJ', 'e', 'y', 'J', '.', 'a', '0', '_', '-', ' ', 'é']
    let seed = 7
    const next = () => {
      seed = (seed * 48271) % 2147483647
      return seed
    }
    let redacted = 0
    for (let sample = 0; sample < 5000; sample++) {
      let text = ''
      const length = next() % 120
      for (let index = 0; index < length; index++) {
        text +=
          next() % 2 === 0 ? 'abcdefghij'.slice(0, next() % 11) : alphabet[next() % alphabet.length]
      }
      const expected = text.replace(JWT_SHAPE, '[redacted:jwt]')
      expect(redactString(text)).toBe(expected)
      redacted += expected === text ? 0 : 1
    }
    expect(redacted).toBeGreaterThan(100)
    const fakeToken = `eyJ${'FAKEheader'.repeat(2)}.${'FAKEpayload'.repeat(2)}.${'FAKEsig'.repeat(2)}`
    expect(redactString(`aeyJx ${fakeToken}.tail`)).toBe('aeyJx [redacted:jwt].tail')
  })
})

describe('redactor — attribute-key blocklist', () => {
  it('drops compound structured secret-bearing keys with plain values', () => {
    const out = redactValue({
      ANTHROPIC_API_KEY: 'plain-anthropic',
      client_secret: 'plain-client',
      accessToken: 'plain-access',
      refreshToken: 'plain-refresh',
      access_token: 'plain-access-snake',
      refresh_token: 'plain-refresh-snake',
      'x-api-key': 'plain-x-api',
      private_key: 'plain-private',
      auth_token: 'plain-auth',
      AUTH_TOKEN: 'plain-auth-upper',
      sessionToken: 'plain-session',
      githubToken: 'plain-github',
      DB_PASSWORD: 'plain-db',
      DB_PASS: 'plain-db-pass',
      DB_PASSWD: 'plain-db-passwd',
      MYSQL_PWD: 'plain-mysql-pwd',
      serverSecretKey: 'plain-server',
      sshKeyPassphrase: 'plain-passphrase',
      keep: 'ok'
    })
    expect(out).not.toHaveProperty('ANTHROPIC_API_KEY')
    expect(out).not.toHaveProperty('client_secret')
    expect(out).not.toHaveProperty('accessToken')
    expect(out).not.toHaveProperty('refreshToken')
    expect(out).not.toHaveProperty('access_token')
    expect(out).not.toHaveProperty('refresh_token')
    expect(out).not.toHaveProperty('x-api-key')
    expect(out).not.toHaveProperty('private_key')
    expect(out).not.toHaveProperty('auth_token')
    expect(out).not.toHaveProperty('AUTH_TOKEN')
    expect(out).not.toHaveProperty('sessionToken')
    expect(out).not.toHaveProperty('githubToken')
    expect(out).not.toHaveProperty('DB_PASSWORD')
    expect(out).not.toHaveProperty('DB_PASS')
    expect(out).not.toHaveProperty('DB_PASSWD')
    expect(out).not.toHaveProperty('MYSQL_PWD')
    expect(out).not.toHaveProperty('serverSecretKey')
    expect(out).not.toHaveProperty('sshKeyPassphrase')
    expect(out).toHaveProperty('keep', 'ok')
  })

  it('keeps attributes that only look like short password names', () => {
    const attributes = { pass: 5, pwd: '/work', oldPwd: '/home', stopWdMs: 3, bypass: 'yes' }
    expect(redactValue(attributes)).toEqual(attributes)
  })
})

describe('redactor — server-mode path redaction', () => {
  it('strips structured and embedded local paths in server mode while preserving local client mode and URLs', () => {
    const sample = {
      attributes: {
        cwd: '/Users/alice/work/secret-repo',
        'worktree.path': 'C:\\Users\\alice\\orca\\private-app',
        targetPath: '\\\\wsl$\\Ubuntu\\home\\alice\\repo',
        socketPath: '/tmp/orca-alice/daemon.sock',
        'repo.maintenance_key': 'local::/Users/alice smith/secret-repo/.git',
        'git.common_dir_hash': 'a1b2c3d4e5f67890',
        endpoint: 'https://orca.dev/v1/feedback',
        note: "ENOENT '/Users/alice/My Projects/secret-repo/file.ts' via file:///Users/alice/repo and ~/secrets/key and C:/Users/alice/repo and %USERPROFILE%\\orca"
      }
    }

    // Local client mode keeps paths intact for self-debugging.
    expect(redactValue(sample, 'client')).toMatchObject({
      attributes: {
        cwd: '/Users/alice/work/secret-repo',
        'worktree.path': 'C:\\Users\\alice\\orca\\private-app'
      }
    })

    // Server mode strips all structured and embedded paths while keeping hashes and HTTPS URLs.
    const serverOut = redactValue(sample, 'server')
    expect(serverOut).toMatchObject({
      attributes: {
        cwd: '[redacted:path]',
        'worktree.path': '[redacted:path]',
        targetPath: '[redacted:path]',
        socketPath: '[redacted:path]',
        'repo.maintenance_key': '[redacted:path]',
        'git.common_dir_hash': 'a1b2c3d4e5f67890',
        endpoint: 'https://orca.dev/v1/feedback'
      }
    })
    const serializedServer = JSON.stringify(serverOut)
    expect(serializedServer).not.toContain('alice')
    expect(serializedServer).not.toContain('secret-repo')
    expect(serializedServer).not.toContain('USERPROFILE')
    expect(serializedServer).toContain('ENOENT')

    // Idempotent across repeated server redaction passes.
    expect(redactValue(serverOut, 'server')).toEqual(serverOut)

    // Span exit causes also strip embedded paths in server mode.
    const span = redactSpan(
      {
        name: 'git.exec',
        traceId: 't1',
        spanId: 's1',
        kind: 'internal',
        startTimeUnixNano: '1',
        endTimeUnixNano: '2',
        durationMs: 1,
        attributes: { cwd: '/Users/alice/private-repo' },
        events: [],
        exit: { _tag: 'Failure', cause: 'Error: spawn git ENOENT in /Users/alice/private-repo' }
      },
      'server'
    )
    expect(span.attributes.cwd).toBe('[redacted:path]')
    expect(span.exit.cause).toBe('Error: spawn git ENOENT in [redacted:path]')
  })

  it.each([
    {
      name: 'unquoted //wsl.localhost and //wsl$ roots',
      input: 'open //wsl.localhost/Ubuntu/home/alice/secret.txt and //wsl$/Debian/home/bob/x now',
      expected: 'open [redacted:path] and [redacted:path] now'
    },
    {
      name: "Orca's own //wsl/<distro> alias",
      input: 'remap //wsl/ubuntu/home/alice/repo done',
      expected: 'remap [redacted:path] done'
    },
    {
      name: 'quoted roots with spaces',
      input:
        'read "//wsl.localhost/Ubuntu/My Docs/alice/secret.txt" and \'//wsl/ubuntu/My Docs/b.txt\' done',
      expected: 'read [redacted:path] and [redacted:path] done'
    },
    {
      name: 'escaped spaces',
      input: 'read //wsl.localhost/Ubuntu/My\\ Docs/alice/secret.txt done',
      expected: 'read [redacted:path] done'
    },
    {
      name: 'label:// refusal codes',
      input: 'folder_workspace_path_missing://wsl.localhost/Ubuntu/home/alice/repo',
      expected: 'folder_workspace_path_missing:[redacted:path]'
    },
    {
      name: 'lookalike hosts and https URLs',
      input:
        'keep //wsl.localhost.example.com/share, //wslfoo/x, https://wsl.localhost.example.com/a and https://github.com/stablyai/orca',
      expected:
        'keep //wsl.localhost.example.com/share, //wslfoo/x, https://wsl.localhost.example.com/a and https://github.com/stablyai/orca'
    },
    {
      name: 'spaced stack frames, keeping web frames and prose',
      input:
        'Error: x\r\n    at async f (C:\\Users\\Alice Smith\\a.js:1:2)\r\n    at eval (eval at g (/Users/alice/Client Projects/a.js:1:2), <anonymous>:1:1)\r\n    at h (https://example.com/a.js:1:2)\r\nread C:\\a.txt at noon',
      expected:
        'Error: x\r\n    at async f ([redacted:path])\r\n    at eval (eval at g ([redacted:path])\r\n    at h (https://example.com/a.js:1:2)\r\nread [redacted:path] at noon'
    },
    {
      name: 'a spaced last stack frame cut off before its line number',
      input: 'Error: x\n    at f (C:\\Users\\Alice Smith\\Client X\\ind',
      expected: 'Error: x\n    at f ([redacted:path]'
    },
    {
      name: 'two spaced stack frames on one line',
      input: 'at f (/Users/alice/Client Projects/a.js:1:2) at g (/Users/bob smith/b.js:3:4)',
      expected: 'at f ([redacted:path]) at g ([redacted:path])'
    },
    {
      name: 'a quoted path with a space before a separator in a stack frame',
      input: 'at open "/Users/alice/Client Secret /x/a.js":1:2',
      expected: 'at open [redacted:path]:1:2'
    },
    {
      name: 'unquoted profile names with spaces',
      input:
        'Saved to C:\\Users\\John Smith\\Documents\\secret.txt now, C:/Users/John Smith/a now, /Users/John Smith/Documents/secret.txt now, /Users/Mary Jane Smith/x.txt now, spawn C:\\Users\\John Smith\\x.exe ENOENT',
      expected:
        'Saved to [redacted:path] now, [redacted:path] now, [redacted:path] now, [redacted:path] now, spawn [redacted:path] ENOENT'
    },
    {
      name: 'lowercase and digit-first spaced profile names, and an escaped space in the last folder',
      input:
        'read /Users/john Smith/My Docs/secret.txt now, C:\\Users\\john Smith\\My Docs\\secret.txt now, /Users/7up Smith/x.txt now, ~/My\\ Notes now',
      expected:
        'read [redacted:path] now, [redacted:path] now, [redacted:path] now, [redacted:path] now'
    },
    {
      name: 'a lowercase word in a spaced profile name, but not lowercase prose after a bare profile folder',
      input:
        'read /Users/mary jane/app now, C:\\\\Users\\\\mary jane\\\\app now, /Users/John van Smith/My Docs/a now, /Users/mary and src/main.ts, C:\\Users\\bob and D:\\x now, /Users/bob is not a/b',
      expected:
        'read [redacted:path] now, [redacted:path] now, [redacted:path] now, [redacted:path] and src/main.ts, [redacted:path] and [redacted:path] now, [redacted:path] is not a/b'
    },
    {
      name: 'error codes after a profile name, but not other words in capitals',
      input:
        'open /Users/bob gives EACCES/EPERM, /Users/mary jane ENOENT ERR_ACCESS_DENIED/EPERM: x, /Users/mary jane EMMA/EPERM x, /Users/mary jane EPERM/app x, /Users/anna de SMITH/ x',
      expected:
        'open [redacted:path] EACCES/EPERM, [redacted:path] ENOENT ERR_ACCESS_DENIED/EPERM: x, [redacted:path] x, [redacted:path] x, [redacted:path] x'
    },
    {
      name: 'a flag at the end of such a path, whose value stays redacted',
      input: 'run /Users/mary jane/--token abcdef1234567890ab x',
      expected: 'run [redacted:path] jane/--token [redacted:labeled-kv] x'
    },
    {
      name: 'unquoted project folders with spaces',
      input:
        'Saved to C:\\Users\\John Smith\\My Docs\\secret.txt now, open /Users/John Smith/Client Secret/private-repo/file.js now, read /home/John Smith/My Projects/secret.txt and ~/My Notes/a.txt now, copy C:/work/My Project/a.txt and file:///Users/John Smith/My Docs/b.txt and //wsl.localhost/Ubuntu/My Docs/c.txt now',
      expected:
        'Saved to [redacted:path] now, open [redacted:path] now, read [redacted:path] and [redacted:path] now, copy [redacted:path] and [redacted:path] and [redacted:path] now'
    },
    {
      name: 'prose and URLs after spaced paths stay',
      input:
        'open C:\\Users\\John Smith\\My Docs\\secret.txt https://example.com/help now, /Users/John Smith/My Docs/a.txt read/write access denied, spawn /home/John Smith/My Projects/x Read/write ENOENT',
      expected:
        'open [redacted:path] https://example.com/help now, [redacted:path] read/write access denied, spawn [redacted:path] Read/write ENOENT'
    },
    {
      name: 'prose, URLs and paths after an unquoted path',
      input:
        '/tmp/report.txt https://example.com/help now, /Users/bob read/write access denied, spawn /usr/bin/git origin/main ENOENT, C:\\Users\\bob D:\\c\\d.txt x, HOME=/Users/bob PATH=/usr/bin',
      expected:
        '[redacted:path] https://example.com/help now, [redacted:path] read/write access denied, spawn [redacted:path] origin/main ENOENT, [redacted:path] [redacted:path] x, HOME=[redacted:path] PATH=[redacted:path]'
    }
  ])('redacts paths in server mode: $name', ({ input, expected }) => {
    const once = redactString(input, 'server')
    expect(once).toBe(expected)
    expect(redactString(once, 'server')).toBe(once)
  })

  it('redacts whole Windows and space-containing home paths without touching tilde prose', () => {
    const input =
      'read ~\\acme\\secret.txt and "~/My Notes/a.txt", \'~\\My Docs\\b.txt\', `~/My Notes/c.txt` and ~/My\\ Notes/d.txt'
    const once = redactString(input, 'server')
    expect(once).toBe(
      'read [redacted:path] and [redacted:path], [redacted:path], [redacted:path] and [redacted:path]'
    )
    expect(redactString(once, 'server')).toBe(once)

    const prose = 'bare ~ and ~user, approx ~5/10, a~/b, a~\\b and https://example.com/~/docs'
    expect(redactString(prose, 'server')).toBe(prose)
  })

  it('redacts quoted and escaped-space file:// URLs whole without touching bare prose', () => {
    const input =
      'open "file:///Users/alice/My Projects/secret-repo/a.log", \'FILE:///C:/Users/alice/My Docs/b.log\', `file:///Users/alice/My Notes/c.log`, file:///Users/alice/My\\ Docs/d.log and log_file:///Users/alice/a.log'
    const once = redactString(input, 'server')
    expect(once).toBe(
      'open [redacted:path], [redacted:path], [redacted:path], [redacted:path] and log_[redacted:path]'
    )
    expect(redactString(once, 'server')).toBe(once)

    const prose = 'use the file:// scheme for local paths'
    expect(redactString(prose, 'server')).toBe(prose)

    const multiline = redactString('"file:///Users/alice/a.log\nkeep this line"', 'server')
    expect(multiline).toContain('keep this line')
    expect(multiline).not.toContain('alice')
  })
})

describe('redactor — environment lines', () => {
  it.each([
    [
      'HTTP_PROXY=\nError: ECONNREFUSED 127.0.0.1:8080',
      'HTTP_PROXY=\nError: ECONNREFUSED 127.0.0.1:8080'
    ],
    ['EMPTY_VAR=   \nError: missing config', 'EMPTY_VAR=   \nError: missing config'],
    ['FOO=\nBAR=secret2', 'FOO=\nBAR=[redacted:env-value]'],
    [
      'API_FOO=secret1\r\nAPI_BAR=secret2',
      'API_FOO=[redacted:env-value]\r\nAPI_BAR=[redacted:env-value]'
    ],
    [
      'API_FOO=secret1\rAPI_BAR=secret2',
      'API_FOO=[redacted:env-value]\rAPI_BAR=[redacted:env-value]'
    ],
    ['ok\n   \nSECRET_VALUE=topsecret', 'ok\n   \nSECRET_VALUE=[redacted:env-value]'],
    ['ok\n\nSECRET_VALUE=topsecret', 'ok\n\nSECRET_VALUE=[redacted:env-value]'],
    ['\nSECRET_VALUE=topsecret', '\nSECRET_VALUE=[redacted:env-value]'],
    ['FOO\n=not_an_env_assignment', 'FOO\n=not_an_env_assignment'],
    ['\u00a0SECRET_VALUE=topsecret', 'SECRET_VALUE=[redacted:env-value]'],
    ['ok\u2028SECRET_VALUE=topsecret', 'ok\u2028SECRET_VALUE=[redacted:env-value]']
  ])('keeps line boundaries and skips empty .env assignments %#', (input, expected) => {
    expect(redactString(input)).toBe(expected)
    expect(redactString(expected)).toBe(expected)
  })
})

describe('redactor — quoted multiple-line environment values', () => {
  it.each([
    [
      'DB_PASSWORD="first line\nsecond line"\nnext line',
      'DB_PASSWORD=[redacted:env-value]\nnext line'
    ],
    ['CERT_JSON=\'{"a":\n1}\'\nnext line', 'CERT_JSON=[redacted:env-value]\nnext line'],
    ['FOO_VALUE="abc"def-tail\nnext line', 'FOO_VALUE=[redacted:env-value]\nnext line'],
    ['FOO_VALUE="abc" "second-value"\nnext line', 'FOO_VALUE=[redacted:env-value]\nnext line'],
    [
      'FOO_VALUE="open\nBAR_VALUE="secret2',
      'FOO_VALUE=[redacted:env-value]\nBAR_VALUE=[redacted:env-value]'
    ],
    [
      "NOTE='tis broken\nError: can't open file",
      "NOTE=[redacted:env-value]\nError: can't open file"
    ],
    ['API_TOKEN="unfinished\nharness evidence', 'API_TOKEN=[redacted:env-value]\nharness evidence']
  ])('removes the whole value and keeps the evidence after it %#', (input, expected) => {
    expect(redactString(input)).toBe(expected)
    expect(redactString(expected)).toBe(expected)
  })
})

describe('redactor — URL userinfo', () => {
  it.each([
    [
      'fatal: unable to access https://alice:p@ssword@github.com/org/repo',
      'fatal: unable to access https://[redacted]@github.com/org/repo'
    ],
    ['https://alice@corp.com:s3cret@gitlab.com/org/repo', 'https://[redacted]@gitlab.com/org/repo'],
    ['HTTPS://alice:secret@example.com/repo', 'HTTPS://[redacted]@example.com/repo'],
    ['https://user:pa#ss@host/r', 'https://[redacted]@host/r'],
    ['https://user:pa?ss@host/r', 'https://[redacted]@host/r'],
    ['https://user:pa"ss@host/r', 'https://[redacted]@host/r'],
    [
      'GET https://api.example.com?email=alice@example.com {"endpoint":"https://orca.dev","email":"alice@corp.com"} https://docs.example.com#section@v2',
      'GET https://api.example.com?email=alice@example.com {"endpoint":"https://orca.dev","email":"alice@corp.com"} https://docs.example.com#section@v2'
    ]
  ])(
    'redacts full HTTP(S) userinfo without crossing authority delimiters %#',
    (input, expected) => {
      expect(redactString(input)).toBe(expected)
      expect(redactString(expected)).toBe(expected)
      expect(redactProviderTokens(input)).toBe(expected)
    }
  )

  it.each([
    [
      'connect ECONNREFUSED postgres://admin:s3cret@db.internal:5432/app',
      'connect ECONNREFUSED postgres://[redacted]@db.internal:5432/app'
    ],
    [
      'redis://:s3cret@cache:6379 mysql://root:pa#ss@db/app ssh://deploy:p@ss@host/repo.git',
      'redis://[redacted]@cache:6379 mysql://[redacted]@db/app ssh://[redacted]@host/repo.git'
    ],
    ['smtp://me@gmail.com:s3cret@smtp.gmail.com:587', 'smtp://[redacted]@smtp.gmail.com:587'],
    [
      'redis://app:12.s3cret@cache:6379 mysql://root:2024!s3cret@db/app postgres://admin:s3cret@sha256:5432/db redis://[redacted:github-token]:s3cret@cache',
      'redis://[redacted]@cache:6379 mysql://[redacted]@db/app postgres://[redacted]@sha256:5432/db redis://[redacted]@cache'
    ],
    [
      'ssh://git@github.com:22/o/r.git {"url":"redis://cache:6379","email":"alice@corp.com"} ws://localhost:8080?to=alice@corp.com',
      'ssh://git@github.com:22/o/r.git {"url":"redis://cache:6379","email":"alice@corp.com"} ws://localhost:8080?to=alice@corp.com'
    ],
    [
      "'redis://cache:6379',alice@corp.com redis://[::1]:6379,alice@corp.com docker://redis:7@sha256:abc file://C:\\logs\\alice@corp.com\\app.log",
      "'redis://cache:6379',alice@corp.com redis://[::1]:6379,alice@corp.com docker://redis:7@sha256:abc file://C:\\logs\\alice@corp.com\\app.log"
    ],
    [
      'redis://u:pa@ss#word@cache:6379 amqp://u:pa@ss?word@rabbit/v smtp://u:pa?s@s#word@mail',
      'redis://[redacted]@cache:6379 amqp://[redacted]@rabbit/v smtp://[redacted]@mail'
    ],
    [
      'redis://[redacted:openai-key]:pa@ss#word@cache amqp://[REDACTED_SECRET]:s3cret@rabbit ws://[internal]:next@corp.com smtp://u:pw@mail?to=alice@corp.com amqp://u:pw@mq;k=v?x@corp.com',
      'redis://[redacted]@cache amqp://[redacted]@rabbit ws://[internal]:next@corp.com smtp://[redacted]@mail?to=alice@corp.com amqp://[redacted]@mq;k=v?x@corp.com'
    ]
  ])(
    'redacts user:password in other URL schemes and keeps a bare user, a port or an image tag %#',
    (input, expected) => {
      expect(redactString(input)).toBe(expected)
      expect(redactString(expected)).toBe(expected)
      expect(redactProviderTokens(input)).toBe(expected)
    }
  )
})

describe('redactor — secret passed as its own argument', () => {
  const key = 'abc123DEF456ghi7'
  const mark = '[redacted:labeled-kv]'
  // Each is one character or one kind of character away from a token.
  const short = 'abc123DEF456ghi'
  const noDigit = 'abcdefghijklmnop'
  const noLetter = '1234567890123456'

  it.each([
    [
      `mytool --token ${key} --api-key "${key}=="; (x --secret '${key}')`,
      `mytool --token ${mark} --api-key "${mark}"; (x --secret '${mark}')`
    ],
    [
      `--password ${short} --password ${noDigit} --password ${noLetter} --password ${key}`,
      `--password ${short} --password ${noDigit} --password ${noLetter} --password ${mark}`
    ],
    [
      `--no-token ${key} --with-token ${key} x--token ${key} --author ${key} --token ${key}`,
      `--no-token ${key} --with-token ${key} x--token ${key} --author ${key} --token ${mark}`
    ],
    [
      `--secret ${key}/a --secret ${key}:b --token ${key}"c --token "${key} d" --token ${key}`,
      `--secret ${key}/a --secret ${key}:b --token ${key}"c --token "${key} d" --token ${mark}`
    ],
    [
      `--token ${key}.x --token -${key} --token ~${key} --token "+${key}" --token "-${key}" --token "--${key}" --token _${key}`,
      `--token ${key}.x --token -${key} --token ${mark} --token "${mark}" --token "${mark}" --token "--${key}" --token ${mark}`
    ],
    [
      `sh -c 'tool --token ${key}' || echo "x --token ${key}": failed`,
      `sh -c 'tool --token ${mark}' || echo "x --token ${mark}": failed`
    ],
    [
      String.raw`"cmd":"x --token ${key}\" y" --token ${key}\path`,
      String.raw`"cmd":"x --token ${mark}\" y" --token ${key}\path`
    ],
    [
      String.raw`x --token \"${key}\" y --token '${key}'\''z'`,
      String.raw`x --token \"${mark}\" y --token '${key}'\''z'`
    ]
  ])('hides only a whole token-shaped value after a credential flag %#', (input, expected) => {
    expect(redactString(input)).toBe(expected)
    expect(redactString(expected)).toBe(expected)
  })
})

describe('redactor — Slack tokens', () => {
  it.each([
    [
      'socket mode xapp-1-A0123456789-1234567890123-abcdef0123456789 failed',
      'socket mode [redacted:slack-token] failed'
    ],
    ['bot token xoxb-1234567890-abcdef123456 failed', 'bot token [redacted:slack-token] failed'],
    [
      'linuxapp-deployment-1 nginxapp-frontend-web xapp-controller-service xapp-dev',
      'linuxapp-deployment-1 nginxapp-frontend-web xapp-controller-service xapp-dev'
    ]
  ])(
    'redacts Slack app-level and xox tokens without touching ordinary names %#',
    (input, expected) => {
      expect(redactString(input)).toBe(expected)
      expect(redactString(expected)).toBe(expected)
      expect(redactProviderTokens(input)).toBe(expected)
    }
  )
})

describe('redactor — AWS access key IDs', () => {
  it.each([
    [
      'sts key ASIAIOSFODNN7EXAMPLE and iam key AKIAIOSFODNN7EXAMPLE',
      'sts key [redacted:aws-access-key-id] and iam key [redacted:aws-access-key-id]'
    ],
    [
      String.raw`%3DAKIAIOSFODNN7EXAMPLE%2F and \nAKIAIOSFODNN7EXAMPLE`,
      String.raw`%3D[redacted:aws-access-key-id]%2F and \n[redacted:aws-access-key-id]`
    ],
    [
      'region ASIA, label ASIAN1234567890123456, prefix MYASIA0123456789ABCD and AKIA123',
      'region ASIA, label ASIAN1234567890123456, prefix MYASIA0123456789ABCD and AKIA123'
    ]
  ])('redacts AKIA and ASIA access key IDs without touching lookalikes %#', (input, expected) => {
    expect(redactString(input)).toBe(expected)
    expect(redactString(expected)).toBe(expected)
    expect(redactProviderTokens(input)).toBe(expected)
  })
})

describe('redactor — GitLab personal access tokens', () => {
  const classic = ['glpat', 'a1B2c3D4e5F6g7H8i9J0'].join('-')
  const trailingHyphen = ['glpat', 'a1B2c3D4e5F6g7H8i9J-'].join('-')
  const trailingUnderscore = ['glpat', 'a1B2c3D4e5F6g7H8i9J_'].join('-')
  const digitless = ['glpat', 'AbCdEfGhIjKlMnOpQrSt'].join('-')
  const lowerWithDigits = ['glpat', 'abcdefghij123456789-'].join('-')
  const routable = ['glpat', 'c29tZXBheWxvYWR0aGF0aXNyb3V0YWJsZQ.01.120abcdef'].join('-')
  const placeholder = ['glpat', 'your-token-goes-here-now'].join('-')
  const upperPlaceholder = ['glpat', 'YOUR_TOKEN_GOES_HERE_NOW'].join('-')

  it.each([
    [`gitlab token ${classic} failed`, 'gitlab token [redacted:gitlab-token] failed'],
    [
      `ending in hyphen ${trailingHyphen} or underscore ${trailingUnderscore}.`,
      'ending in hyphen [redacted:gitlab-token] or underscore [redacted:gitlab-token].'
    ],
    [
      `digitless ${digitless} and lowercase-digit ${lowerWithDigits}`,
      'digitless [redacted:gitlab-token] and lowercase-digit [redacted:gitlab-token]'
    ],
    [`routable ${routable}. Retry`, 'routable [redacted:gitlab-token]. Retry'],
    [
      `prefix _${classic} foo-${classic} --${classic} suffix`,
      'prefix _[redacted:gitlab-token] foo-[redacted:gitlab-token] --[redacted:gitlab-token] suffix'
    ],
    [
      `glpat-dev glpat-short-123 my${classic} ${placeholder} ${upperPlaceholder} glpat-${'x'.repeat(20)} glpat-${'0'.repeat(20)}`,
      `glpat-dev glpat-short-123 my${classic} ${placeholder} ${upperPlaceholder} glpat-${'x'.repeat(20)} glpat-${'0'.repeat(20)}`
    ]
  ])(
    'redacts classic and routable GitLab PATs without touching placeholders or lookalikes %#',
    (input, expected) => {
      expect(redactString(input)).toBe(expected)
      expect(redactString(expected)).toBe(expected)
      expect(redactProviderTokens(input)).toBe(expected)
    }
  )
})

describe('redactor - Google API keys', () => {
  const key = ['AIza', 'SyA1B2C3D4E5F6G7H8I9J0K1L2M3N4O5P6Q'].join('')
  const prose = `short AIzaShort123 prefix my${key} long ${key}X`
  it.each([
    [
      `https://generativelanguage.googleapis.com/v1beta/models?key=${key}`,
      'https://generativelanguage.googleapis.com/v1beta/models?key=[redacted:google-api-key]'
    ],
    [prose, prose]
  ])('redacts Google/Gemini API keys without touching lookalikes %#', (input, expected) => {
    expect(redactString(input)).toBe(expected)
    expect(redactString(expected)).toBe(expected)
    expect(redactProviderTokens(input)).toBe(expected)
  })
})

describe('redactor - xAI API keys', () => {
  const key40 = ['xai', 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8s9T0'].join('-')
  const key80 = ['xai', 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8s9T0'.repeat(2)].join('-')
  const lowerDigit = ['xai', 'abcdefghijklmnopqrst12345678901234567890'].join('-')
  const repeatedLower = ['xai', 'x'.repeat(40)].join('-')
  const repeatedDigit = ['xai', '0'.repeat(40)].join('-')
  const prose = [
    '@xai-official/grok',
    'xai-grok-cli',
    'xai-short123',
    `my${key40}`,
    `${key40}-suffix`,
    repeatedLower,
    repeatedDigit
  ].join(' ')

  it.each([
    [`grok failed with ${key40}`, 'grok failed with [redacted:xai-api-key]'],
    [`grok failed with ${key80}.`, 'grok failed with [redacted:xai-api-key].'],
    [`lower+digit ${lowerDigit}`, 'lower+digit [redacted:xai-api-key]'],
    [prose, prose]
  ])(
    'redacts xAI/Grok API keys without touching placeholders or lookalikes %#',
    (input, expected) => {
      expect(redactString(input)).toBe(expected)
      expect(redactString(expected)).toBe(expected)
      expect(redactProviderTokens(input)).toBe(expected)
    }
  )
})

describe('redactor - Linear API keys', () => {
  const key40 = ['lin_api', 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8s9T0'].join('_')
  const key48 = ['lin_api', 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8s9T0a1B2c3D4'].join('_')
  const lowerDigit = ['lin_api', 'abcdefghijklmnopqrst12345678901234567890'].join('_')
  const repeatedLower = ['lin_api', 'x'.repeat(40)].join('_')
  const repeatedDigit = ['lin_api', '0'.repeat(40)].join('_')
  const prose = [
    'lin_api_key',
    'lin_api_short123',
    `my${key40}`,
    `${key40}-suffix`,
    repeatedLower,
    repeatedDigit
  ].join(' ')

  it.each([
    [`linear sync failed with ${key40}`, 'linear sync failed with [redacted:linear-api-key]'],
    [`linear sync failed with ${key48}.`, 'linear sync failed with [redacted:linear-api-key].'],
    [`lower+digit ${lowerDigit}`, 'lower+digit [redacted:linear-api-key]'],
    [prose, prose]
  ])(
    'redacts Linear API keys without touching placeholders or lookalikes %#',
    (input, expected) => {
      expect(redactString(input)).toBe(expected)
      expect(redactString(expected)).toBe(expected)
      expect(redactProviderTokens(input)).toBe(expected)
    }
  )
})

describe('redactor - Radius gateway tokens', () => {
  // The opaque OAuth access token: a short version part then three long base64url parts.
  const part = (length: number, chars = 'aB3xY7qW') =>
    chars.repeat(Math.ceil(length / chars.length)).slice(0, length)
  const access = [part(4), part(68), part(380), part(43)].join('.')
  const repeated = [part(4, 'x'), part(68, 'x'), part(380, 'x'), part(43, 'x')].join('.')

  it.each([
    [
      `GET /v1/context failed with ${access}. Retry.`,
      'GET /v1/context failed with [redacted:radius-gateway-token]. Retry.'
    ],
    [
      'RADIUS_API_KEY=synthetic-radius-key\nRADIUS_REFRESH_TOKEN=synthetic-refresh-token\nPI_RADIUS_GATEWAY=https://radius.example.test',
      'RADIUS_API_KEY=[redacted:env-value]\nRADIUS_REFRESH_TOKEN=[redacted:env-value]\nPI_RADIUS_GATEWAY=[redacted:env-value]'
    ],
    [
      `dotted version 1.2.3.4, package app.module.core.util, word ${repeated} here`,
      `dotted version 1.2.3.4, package app.module.core.util, word ${repeated} here`
    ]
  ])(
    'redacts only the opaque gateway access token shape %#',
    (input, expected) => {
      expect(redactString(input)).toBe(expected)
      expect(redactString(expected)).toBe(expected)
      expect(redactProviderTokens(input)).toBe(expected)
    }
  )
})
