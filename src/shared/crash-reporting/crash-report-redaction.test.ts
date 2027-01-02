import { expect, it } from 'vitest'
import { containsSecretLike } from './contains-secret-like'
import { redactSecretLike, sanitizeCrashReportString } from './crash-report-redaction'
import { formatUncapturedCrashReportText } from './crash-reporting'

it('redacts env-style secret assignments whose key word has a prefix', () => {
  expect(
    redactSecretLike(
      'NOTION_TOKEN=ntn_abc123 MY_API_KEY=k1 DB_PASSWORD=p AWS_SECRET_ACCESS_KEY=s private_key: pk access-key=ak'
    )
  ).toBe(
    'NOTION_TOKEN=[redacted] MY_API_KEY=[redacted] DB_PASSWORD=[redacted] AWS_SECRET_ACCESS_KEY=[redacted] private_key=[redacted] access-key=[redacted]'
  )
})

it.each([
  [
    'GITHUB_TOKEN=\nCLIENT_SECRET="my top secret phrase"',
    'GITHUB_TOKEN=\nCLIENT_SECRET=[redacted]'
  ],
  ['API_KEY=\r\nAUTH_TOKEN=Bearer synthetic-key', 'API_KEY=\r\nAUTH_TOKEN=[redacted]'],
  [
    'API_KEY=\nDATABASE_URL="postgres://internal secret words"',
    'API_KEY=\nDATABASE_URL=[redacted]'
  ],
  ['token:\n  password: "my private words"', 'token:\n  password=[redacted]'],
  ['token:\npassword:\n  "my private words"', 'token:\npassword=[redacted]'],
  [
    'token:\n  "secret": "my private words", "keep": 1',
    'token:\n  "secret": [redacted], "keep": 1'
  ],
  ['token:\n  DB_PASS: "my private words"', 'token=[redacted]'],
  ['token:\n  AUTHORIZATION: Basic abc123==', 'token=[redacted]'],
  ['token:\n  DATABASE_URL=\n  "my private words"', 'token=[redacted]'],
  ['token:\n  CLIENT_SECRET="first\nsecond"', 'token:\n  CLIENT_SECRET=[redacted]'],
  ['token:\n  "my private words"', 'token=[redacted]'],
  ['password:\n  QUJDREVG==', 'password=[redacted]'],
  ['token:\n  "secret=my private words"', 'token=[redacted]'],
  [
    'Authorization: Basic QUJDREU=\nError: failed',
    'Authorization: [redacted-secret]\nError: failed'
  ],
  [
    'Authorization:\nBearer\nshort-key\nnext detail',
    'Authorization:\n[redacted-secret]\nnext detail'
  ],
  [
    'Authorization:\r\nBasic\r\nQUJDREU=\r\nError: failed',
    'Authorization:\r\n[redacted-secret]\r\nError: failed'
  ],
  ['Authorization: Token\nshort-key status=401', 'Authorization: [redacted-secret] status=401'],
  ['token:\nBearer "my private words"', 'token=[redacted]'],
  ['token:\nBearer password="my private words"', 'token=[redacted]'],
  [
    String.raw`token:
CLIENT_SECRET='my \'quoted\' private phrase' status=401`,
    'token:\nCLIENT_SECRET=[redacted] status=401'
  ],
  [
    String.raw`token:
CLIENT_SECRET=\'my private phrase\' status=401`,
    'token:\nCLIENT_SECRET=[redacted] status=401'
  ],
  [
    String.raw`token:
\"secret\": \"my \\\"quoted\\\" private phrase\", \"status\":401`,
    String.raw`token:
\"secret\": [redacted], \"status\":401`
  ],
  [
    'token:\nCLIENT_SECRET=\\"first private\nsecond private\\" status=401',
    'token:\nCLIENT_SECRET=[redacted] status=401'
  ],
  ['token:\nCLIENT_SECRET="private_TOKEN="', 'token:\nCLIENT_SECRET=[redacted]'],
  ['token:\nToken ="my private words"', 'token:\nToken=[redacted]'],
  ['token:\nBearer : "my private words"', 'token=[redacted]'],
  ['token:\nconfig: Bearer\nprivateCredential42', 'token=[redacted]'],
  ['token:\nAPI_KEY=Basic\r\n"my private words"', 'token=[redacted]'],
  ['token:\nconfig: Bearer\nDOMException: denied', 'token=[redacted]\nDOMException: denied'],
  ['token:\nFOO=\nTypeError: failed', 'token=[redacted]\nTypeError: failed'],
  ['token:\nQUJDREU=\nError: failed', 'token=[redacted]\nError: failed'],
  [
    'password:\nFOO=\n  at async checkAuth (/app/auth.ts:12)',
    'password=[redacted]\n  at async checkAuth ([redacted-path])'
  ],
  ['password:\nuser: password="my private words"', 'password=[redacted]'],
  ['password:\nuser: Bearer password="my private words"', 'password=[redacted]'],
  ['GITHUB_TOKEN=   \nTypeError: ECONNREFUSED', 'GITHUB_TOKEN=   \nTypeError: ECONNREFUSED'],
  [
    'Error: missing token:\n  at new CheckAuth (/app/auth.ts:12)',
    'Error: missing token:\n  at new CheckAuth ([redacted-path])'
  ]
])('protects a credential across a line break in crash details %#', (input, expected) => {
  expect(sanitizeCrashReportString(input)).toBe(expected)
  expect(sanitizeCrashReportString(expected)).toBe(expected)
})

it('leaves prose and non-secret assignments alone', () => {
  const text =
    'max_tokens=4096 used; MY_TOKEN_COUNT is 3; sort_key=name; mytoken=abc; the secret is out'
  expect(redactSecretLike(text)).toBe(text)
})

it('flags secret-shaped assignments without blocking ordinary issue titles', () => {
  for (const input of [
    'password=hunter2',
    'DB_PASSWORD=s3cr3t99',
    'password = "hunter2"',
    "password='hunter2'",
    'password=`hunter2`',
    '{"password": "hunter2"}',
    String.raw`{\"password\": \"hunter2\"}`,
    'password:hunter2',
    "password: 'hunter2'",
    'api_key: "s3cr3tK3y99"',
    'token=null password=hunter2',
    'token = abc123',
    'password="hunter2',
    'password: "hunter2\nnext line',
    String.raw`password="ab\"cd1234"`,
    'password=ABCD-1234',
    'password:hunter-22',
    'token=eyJhbGci1.eyJzdWIi2.c2lnbmF0',
    'config:password=hunter2'
  ]) {
    expect(containsSecretLike(input), input).toBe(true)
  }

  for (const input of [
    'Reset password: the email never arrives',
    'Client secret: move it to the vault',
    'token=null crashes login',
    'Refresh token: oauth2 flow fails',
    'Access token: sha256 hash mismatch',
    'Client secret: base64 padding bug',
    'Reset password: issue123',
    'password=\nhunter2',
    'token=null&retry=1',
    'token="null" password="undefined." token=`null`',
    'password=`${DB_PASSWORD2}` token={{TOKEN42}}',
    'token=<token123> password=$PASSWORD2 token=[redacted-123]',
    'token=example123 password=placeholder42',
    'token=invalid_grant password=required',
    'max_tokens=4096 token=4096',
    'token=abc12.',
    'token="SHA256." token=base64url token=ed25519',
    'token=https://example.com/v2',
    'https://github.com/acme/app/issues?q=label:token:v2-rollout',
    'Fix token:ORC-1234 parsing',
    'design_token=blue500',
    'password=req.body.p1',
    'The `token=` parameter is lost in step2',
    'The `token=` parameter breaks oauth2 with `state`'
  ]) {
    expect(containsSecretLike(input), input).toBe(false)
  }
})

it('redacts Slack xoxe- refresh tokens', () => {
  expect(redactSecretLike('refresh xoxe-1-made-up-example-token')).toBe('refresh [redacted-secret]')
})

it('redacts AWS AKIA and ASIA temporary access key IDs without touching lookalikes', () => {
  const secret = 'sts ASIAIOSFODNN7EXAMPLE and iam AKIAIOSFODNN7EXAMPLE'
  expect(containsSecretLike(secret)).toBe(true)
  expect(redactSecretLike(secret)).toBe('sts [redacted-secret] and iam [redacted-secret]')
  expect(sanitizeCrashReportString(secret)).toBe('sts [redacted-secret] and iam [redacted-secret]')

  const prose = 'region ASIA, label ASIAN1234567890123456, prefix MYASIA0123456789ABCD and AKIA123'
  expect(containsSecretLike(prose)).toBe(false)
  expect(redactSecretLike(prose)).toBe(prose)
  expect(sanitizeCrashReportString(prose)).toBe(prose)
})

it('redacts Slack xapp- app-level tokens', () => {
  const token = 'xapp-1-A0123456789-1234567890123-madeupexample'
  expect(containsSecretLike(token)).toBe(true)
  expect(redactSecretLike(`socket ${token} closed`)).toBe('socket [redacted-secret] closed')
  expect(sanitizeCrashReportString(`socket ${token} closed`)).toBe(
    'socket [redacted-secret] closed'
  )
  const names = 'linuxapp-deployment-1 nginxapp-frontend-web xapp-controller-service xapp-dev'
  expect(redactSecretLike(names)).toBe(names)
})

it('redacts classic and routable GitLab personal access tokens without touching lookalikes', () => {
  const classic = ['glpat', 'a1B2c3D4e5F6g7H8i9J0'].join('-')
  const trailingHyphen = ['glpat', 'a1B2c3D4e5F6g7H8i9J-'].join('-')
  const longTrailingHyphen = ['glpat', 'a1B2c3D4e5F6g7H8i9J0-'].join('-')
  const routable = ['glpat', 'c29tZXBheWxvYWR0aGF0aXNyb3V0YWJsZQ.01.120abcdef'].join('-')

  for (const token of [classic, trailingHyphen, longTrailingHyphen, routable]) {
    expect(containsSecretLike(`gitlab ${token}`)).toBe(true)
    expect(redactSecretLike(`gitlab ${token}. Retry`)).toBe('gitlab [redacted-secret]. Retry')
    expect(sanitizeCrashReportString(`gitlab ${token}. Retry`)).toBe(
      'gitlab [redacted-secret]. Retry'
    )
  }

  for (const prefix of ['_', 'foo-', '--']) {
    expect(redactSecretLike(`prefix ${prefix}${classic}`)).toBe(`prefix ${prefix}[redacted-secret]`)
    expect(sanitizeCrashReportString(`prefix ${prefix}${classic}`)).toBe(
      `prefix ${prefix}[redacted-secret]`
    )
  }

  const lookalikes = `glpat-dev glpat-short-123 my${classic}`
  expect(containsSecretLike(lookalikes)).toBe(false)
  expect(redactSecretLike(lookalikes)).toBe(lookalikes)
  expect(sanitizeCrashReportString(lookalikes)).toBe(lookalikes)
})

it('redacts a whole private key that follows a secret key name', () => {
  const key =
    '-----BEGIN RSA PRIVATE KEY-----\nmade-up-body\nmade-up-end\n-----END RSA PRIVATE KEY-----'
  const text = `private_key: ${key}\nDEPLOY_SECRET="${key}"\nnext line`
  const redacted = 'private_key=[redacted]\nDEPLOY_SECRET=[redacted]\nnext line'
  expect(redactSecretLike(text)).toBe(redacted)
  expect(sanitizeCrashReportString(text)).toBe(redacted)
})

it('redacts a whole PGP private key block, alone or after a secret key name', () => {
  const key =
    '-----BEGIN PGP PRIVATE KEY BLOCK-----\n\nmade-up-body\n-----END PGP PRIVATE KEY BLOCK-----'
  const text = `${key}\nprivate_key: ${key}\nnext line`
  const redacted = '[redacted-secret]\nprivate_key=[redacted]\nnext line'
  expect(containsSecretLike(key)).toBe(true)
  expect(redactSecretLike(text)).toBe(redacted)
  expect(sanitizeCrashReportString(text)).toBe(redacted)
})

it('redacts to the end after a private key left open inside a PGP block', () => {
  const text =
    '-----BEGIN PGP PRIVATE KEY BLOCK-----\n-----BEGIN RSA PRIVATE KEY-----\n-----END PGP PRIVATE KEY BLOCK-----\nmade-up-body'
  expect(redactSecretLike(text)).toBe('[redacted-secret]')
  expect(sanitizeCrashReportString(text)).toBe('[redacted-secret]')
})

it('redacts Bearer tokens across header, quoted, unquoted, assignment-overlap, and multiline forms', () => {
  const token = 'a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p6'
  expect(containsSecretLike(`Authorization: Bearer ${token}`)).toBe(true)
  expect(redactSecretLike(`Authorization: Bearer ${token}`)).toBe(
    'Authorization: [redacted-secret]'
  )
  expect(sanitizeCrashReportString(`Authorization: Bearer ${token}`)).toBe(
    'Authorization: [redacted-secret]'
  )
  for (const input of [
    `access_token: Bearer ${token}`,
    `access_token: "Bearer ${token}"`,
    `access_token='Bearer ${token}'`
  ]) {
    expect(redactSecretLike(input)).toBe('access_token=[redacted]')
    expect(sanitizeCrashReportString(input)).toBe('access_token=[redacted]')
  }
  const overlapping = 'Authorization: Bearer ANTHROPIC_AUTH_TOKEN=opaqueCredentialValue42'
  expect(redactSecretLike(overlapping)).not.toContain('opaqueCredentialValue42')
  expect(sanitizeCrashReportString(overlapping)).not.toContain('opaqueCredentialValue42')

  const multiline = 'access_token: Bearer\nsafe text'
  expect(redactSecretLike(multiline)).toBe('access_token=[redacted]\nsafe text')
  expect(sanitizeCrashReportString(multiline)).toBe('access_token=[redacted]\nsafe text')
})

it('redacts unclosed quoted secret assignments through EOL/EOF while preserving closed-quote boundaries', () => {
  expect(redactSecretLike('PASSWORD="first second secr')).toBe('PASSWORD=[redacted]')
  expect(redactSecretLike("PASSWORD='first second secr")).toBe('PASSWORD=[redacted]')
  expect(redactSecretLike('\\"PASSWORD\\":\\"first second secr')).toBe('\\"PASSWORD=[redacted]')
  expect(redactSecretLike('\\"PASSWORD\\":\\"first second secr\\')).toBe('\\"PASSWORD=[redacted]')
  expect(redactSecretLike('PASSWORD="first second secr\nsafe next line')).toBe(
    'PASSWORD=[redacted]\nsafe next line'
  )
  expect(redactSecretLike("PASSWORD='first second secr\r\nsafe next line")).toBe(
    'PASSWORD=[redacted]\r\nsafe next line'
  )
  expect(redactSecretLike('\\"PASSWORD\\":\\"first second secr\nsafe next line')).toBe(
    '\\"PASSWORD=[redacted]\nsafe next line'
  )
  expect(redactSecretLike('password="secret" safe text')).toBe('password=[redacted] safe text')
  expect(redactSecretLike("password='secret' safe text")).toBe('password=[redacted] safe text')
  expect(redactSecretLike('\\"password\\":\\"secret\\",\\"other\\":\\"visible\\"')).toBe(
    '\\"password=[redacted],\\"other\\":\\"visible\\"'
  )
  expect(redactSecretLike('password="first" token="second"')).toBe(
    'password=[redacted] token=[redacted]'
  )
  expect(redactSecretLike('PASSWORD="first \\" second secr\\')).toBe('PASSWORD=[redacted]')
  expect(redactSecretLike('PASSWORD="first \\" second secr\\\nsafe next line')).toBe(
    'PASSWORD=[redacted]\nsafe next line'
  )
  expect(redactSecretLike('PASSWORD="first \\" secret, token="second"')).toBe(
    'PASSWORD=[redacted], token=[redacted]'
  )
  expect(redactSecretLike('password="a, token=b" safe text')).toBe('password=[redacted] safe text')
})

it.each([
  {
    name: 'unquoted //wsl.localhost and //wsl$ roots',
    input: 'open //wsl.localhost/Ubuntu/home/alice/secret.txt and //wsl$/Debian/home/bob/x now',
    expected: 'open [redacted-path] and [redacted-path] now'
  },
  {
    name: "Orca's own //wsl/<distro> alias",
    input: 'remap //wsl/ubuntu/home/alice/repo done',
    expected: 'remap [redacted-path] done'
  },
  {
    name: 'quoted roots with spaces',
    input:
      'read "//wsl.localhost/Ubuntu/My Docs/alice/secret.txt" and \'//wsl/ubuntu/My Docs/b.txt\' done',
    expected: 'read [redacted-path] and [redacted-path] done'
  },
  {
    name: 'escaped spaces',
    input: 'read //wsl.localhost/Ubuntu/My\\ Docs/alice/secret.txt done',
    expected: 'read [redacted-path] done'
  },
  {
    name: 'label:// refusal codes',
    input: 'folder_workspace_path_missing://wsl.localhost/Ubuntu/home/alice/repo',
    expected: 'folder_workspace_path_missing:[redacted-path]'
  },
  {
    name: 'lookalike hosts and https URLs',
    input:
      'keep //wsl.localhost.example.com/share, //wslfoo/x, https://wsl.localhost.example.com/a, https://example.com//wsl.localhost/x and https://github.com/stablyai/orca',
    expected:
      'keep //wsl.localhost.example.com/share, //wslfoo/x, https://wsl.localhost.example.com/a, https://example.com//wsl.localhost/x and https://github.com/stablyai/orca'
  }
])('redacts forward-slash WSL paths in crash reports: $name', ({ input, expected }) => {
  const once = sanitizeCrashReportString(input)
  expect(once).toBe(expected)
  expect(sanitizeCrashReportString(once)).toBe(once)
})

it.each([
  {
    name: 'Windows and macOS profile folders',
    input:
      'open C:\\Users\\John Smith\\AppData\\state.json failed, C:/Users/John Smith/a now, /Users/Mary Jane Smith/x.txt now, spawn C:\\Users\\Ana María Pérez\\x.exe ENOENT',
    expected:
      'open [redacted-path] failed, [redacted-path] now, [redacted-path] now, spawn [redacted-path] ENOENT'
  },
  {
    name: 'prose after a path',
    input: 'open C:\\Users\\bob\\a.ts and Retry later, /Users/bob read/write access denied',
    expected: 'open [redacted-path] and Retry later, [redacted-path] read/write access denied'
  },
  {
    name: 'a lowercase word in the name',
    input:
      'open /Users/mary jane/app now, C:\\Users\\mary jane\\app now, /Users/John van Smith/app now, C:\\\\Users\\\\ada de la cruz\\\\a now, /Users/mary jane/authorization: Basic abc123 x, /Users/alex dev/密码: abc123 x, /Users/token= jane/x"shortKey9 x',
    expected:
      'open [redacted-path] now, [redacted-path] now, [redacted-path] now, [redacted-path] now, [redacted-path] [redacted-secret] x, [redacted-path] x, [redacted-path],password=[redacted] x'
  },
  {
    name: 'error codes after a profile name, but not other words in capitals',
    input:
      'open /Users/bob gives EACCES/EPERM, /Users/mary jane ENOENT ERR_ACCESS_DENIED/EPERM: x, /Users/mary jane Bearer EACCES/EPERM, /Users/mary jane EMMA/EPERM x, /Users/mary jane EPERM/app x, /Users/anna de SMITH/ x',
    expected:
      'open [redacted-path] EACCES/EPERM, [redacted-path] ENOENT ERR_ACCESS_DENIED/EPERM: x, [redacted-path] EACCES/EPERM, [redacted-path] x, [redacted-path] x, [redacted-path] x'
  },
  {
    name: 'lowercase prose after a bare profile folder',
    input:
      'open /Users/mary and src/main.ts, /Users/mary or read/write, C:\\Users\\bob and D:\\x now, /Users/bob is not a/b, /Users/bob over nfs/smb',
    expected:
      'open [redacted-path] and src/main.ts, [redacted-path] or read/write, [redacted-path] and [redacted-path] now, [redacted-path] is not a/b, [redacted-path] over nfs/smb'
  },
  {
    name: 'a quoted path, which the quoted rules take whole',
    input: 'open "C:/Users/John Smith/My Docs/a.txt" failed',
    expected: 'open [redacted-path] failed'
  },
  {
    name: 'a secret key inside a path, whose value stays redacted',
    input:
      'cwd C:/Users/John Smith/password: hunter2abc9 x, /Users/John Smith/a;password=\\"hunter2 abc\\" x, /Users/John Smith/Bearer abcdefghijklmnopqrstuvwxyz',
    expected:
      'cwd [redacted-path] Smith/password=[redacted] x, [redacted-path] Smith/a;password=[redacted] x, [redacted-path] Smith/[redacted-secret]'
  }
])('redacts profile names with spaces in crash reports: $name', ({ input, expected }) => {
  const once = sanitizeCrashReportString(input)
  expect(once).toBe(expected)
  expect(sanitizeCrashReportString(once)).toBe(once)
})

it.each([
  ['an unquoted uppercase scheme', 'at f (FILE:///Users/alice/secret.log)'],
  ['an unquoted mixed-case scheme', 'at f (File:///home/alice/secret.log)'],
  ['a double-quoted uppercase scheme', 'opened "FILE:///Users/alice/My Docs/a.log" ok'],
  ['a single-quoted file URL', "opened 'file:///Users/alice/My Docs/a.log' ok"],
  ['a backtick-quoted file URL', 'opened `file:///Users/alice/My Docs/a.log` ok'],
  ['a two-slash file URL', 'at f (file://Users/alice/secret.log)'],
  ['a two-slash Windows file URL', 'at f (file://C:/Users/alice/secret.log)'],
  ['a backslash-separated file URL', 'at f (file://\\Users\\alice\\secret.log)'],
  ['a localhost authority', 'at f (file://localhost/Users/alice/secret.log)'],
  ['a host/share authority', 'at f (file://nas.corp.local/finance/alice/pay.xlsx)']
])('redacts file:// URLs: %s', (_case, value) => {
  expect(sanitizeCrashReportString(value, 4_000)).not.toContain('alice')
})

it.each([
  [
    'darwin',
    'at _i (file:///Users/alice/Orca.app/out/renderer/assets/Terminal-CHo8p2a1.js:1:7269)'
  ],
  ['linux', 'at _i (file:///home/alice/.local/share/orca/assets/client-CXJwj0PF.js:8:27510)'],
  ['win32 URL', 'at _i (file:///C:/Users/alice/AppData/orca/assets/Terminal-CHo8p2a1.js:1:7269)'],
  ['win32 backslash', 'at _i (C:\\Users\\alice\\AppData\\orca\\Terminal-CHo8p2a1.js:1:7269)'],
  ['spaced win32', 'at _i (C:\\Users\\Alice Smith\\Client X\\index.js:1:7269)'],
  ['spaced win32 forward-slash', 'at _i (C:/Users/Alice Smith/Client X/index.js:1:7269)'],
  ['spaced win32 with brackets', 'at _i (C:\\Program Files (x86)\\Client X\\index.js:1:7269)'],
  ['spaced UNC', 'at _i (\\\\srv\\Client Share\\index.js:1:7269)'],
  ['spaced darwin', 'at _i (/Users/alice/Client Projects/index.js:1:7269)'],
  [
    'spaced async CRLF',
    'Error: x\r\n    at async C:\\Users\\Alice Smith\\a.js:1:2\r\nread C:\\a.txt at noon',
    'Error: x\r\n    at async [redacted-path]\r\nread [redacted-path] at noon'
  ],
  [
    'spaced cut-off',
    'Error: x\n    at fs (node:fs:1:2)\n    at _i (C:\\Users\\Alice Smith\\Client X\\ind',
    'Error: x\n    at fs (node:fs:1:2)\n    at _i ([redacted-path]'
  ],
  [
    'spaced two-on-one-line',
    'at f (/Users/alice/Client Projects/a.js:1:2) at g (/Users/bob smith/b.js:3:4)',
    'at f ([redacted-path]) at g ([redacted-path])'
  ],
  [
    'spaced quoted',
    'at open "/Users/alice/Client Secret /x/a.js":1:2',
    'at open [redacted-path]:1:2'
  ],
  [
    'spaced secret-bearing',
    `at sk-${'a1'.repeat(12)} (C:\\Users\\Alice Smith\\a.js?sk-${'b2'.repeat(12)}:1:2)`,
    'at [redacted-secret] ([redacted-path])'
  ]
])('redacts a %s stack frame whole', (_platform, frame, expected = 'at _i ([redacted-path])') => {
  const once = sanitizeCrashReportString(frame, 4_000)
  expect(once).toBe(expected)
  expect(sanitizeCrashReportString(once, 4_000)).toBe(once)
})

it('leaves bare file:// in prose alone and does not cross newlines in quoted file URLs', () => {
  const prose = 'use the file:// scheme for local paths'
  expect(sanitizeCrashReportString(prose, 4_000)).toBe(prose)

  const multiline = sanitizeCrashReportString('"file:///Users/alice/a.log\nkeep this line"', 4_000)
  expect(multiline).toContain('keep this line')
  expect(multiline).not.toContain('alice')
})

it('redacts forward-slash Windows drive and home paths without touching tilde prose', () => {
  const winInput = [
    'open "C:/Users/alice/My Projects/secret-repo/a.log",',
    'C:/secret.txt and C:/Users/alice/My\\ Docs/b.log'
  ].join(' ')
  const winOut = sanitizeCrashReportString(winInput, 4_000)
  expect(winOut).toBe('open [redacted-path], [redacted-path] and [redacted-path]')
  expect(sanitizeCrashReportString(winOut, 4_000)).toBe(winOut)

  const homeInput = [
    'read ~\\acme\\secret.txt and ~/secret.txt and',
    '"~/My Notes/a.txt", \'~\\My Docs\\b.txt\', `~/My Notes/c.txt` and ~/My\\ Notes/d.txt'
  ].join(' ')
  const homeOut = sanitizeCrashReportString(homeInput, 4_000)
  expect(homeOut).toBe(
    'read [redacted-path] and [redacted-path] and [redacted-path], [redacted-path], [redacted-path] and [redacted-path]'
  )
  expect(sanitizeCrashReportString(homeOut, 4_000)).toBe(homeOut)

  const prose =
    'created ~/.codex, bare ~ and ~user, approx ~5/10, a~/b, a~\\b and https://example.com/~/docs'
  expect(sanitizeCrashReportString(prose, 4_000)).toBe(prose)
})

it('never shows a secret that follows or is glued to a path', () => {
  expect(sanitizeCrashReportString('cwd C:\\Users\\alice\\ failed to open')).toBe(
    'cwd [redacted-path] failed to open'
  )
  const token = 'a1b2c3d4e5f6g7h8i9j0k1l2'
  for (const [input, expected] of [
    ['cwd C:/Users/alice\\ password: hunter2 x', 'cwd [redacted-path] x'],
    ['cwd ~\\a\\ password: hunter2 x', 'cwd [redacted-path] x'],
    ['C:/app,password: hunter2 x', '[redacted-path] x'],
    ['"~/app failed, password="hunter2 abc"', '"[redacted-path] failed, password=[redacted]'],
    [`~/app,bearer ${token} x`, '[redacted-path] x'],
    ['password="C:/a b token=x y z"', 'password=[redacted]'],
    ['\\\\srv\\share\\f&~/My\\ Docs/a&token: ~/x', '[redacted-path] Docs/a&token=[redacted]']
  ]) {
    expect(sanitizeCrashReportString(input)).toBe(expected)
  }
})

it('redacts a password after a Chinese, Japanese or Korean label or a fullwidth colon', () => {
  for (const [input, expected] of [
    ['登录密码：demo-not-real，点击后卡死', '登录密码=[redacted]，点击后卡死'],
    ['パスワード: "demo not real" x', 'パスワード=[redacted] x'],
    ['비밀번호: demo-not-real x', '비밀번호=[redacted] x'],
    ['DB_PASSWORD：demo，not-real x', 'DB_PASSWORD=[redacted] x'],
    ['open /Users/ada/a.png，密码: demo-not-real x', 'open [redacted-path]password=[redacted] x'],
    ['cwd C:/Users/ada/my_password： demo-not-real x', 'cwd [redacted-path]password=[redacted] x'],
    ['SSH 키 암호 문구: "demo not real" x', 'SSH 키 암호 문구=[redacted] x'],
    ['パスフレーズ：demo-not-real x', 'パスフレーズ=[redacted] x'],
    ['액세스 토큰: 1200-demo x', '액세스 토큰=[redacted] x'],
    ['入力トークン：1200、出力トークン：3,400。', '入力トークン：1200、出力トークン：3,400。'],
    ['密码：“demo not real\nnext line', '密码=[redacted]\nnext line'],
    ['密码：「demo’s not real」 x', '密码=[redacted] x'],
    ['open /tmp/a，密码：「demo’s not real」 x', 'open [redacted-path]password=[redacted] x'],
    ['密码：‘demo’s not real’，点击后卡死', '密码=[redacted]，点击后卡死'],
    ['密码：‘demo’s not real\nnext line', '密码=[redacted]\nnext line'],
    ['open /tmp/a，密码：‘demo’s not real’ x', 'open [redacted-path]password=[redacted] x'],
    ['密码：‘demo’x, 口令:\n‘not real’', '密码=[redacted]'],
    ['open /tmp/a，密码：‘demo’x, 口令:\nreal', 'open [redacted-path]password=[redacted]'],
    ['密码： token ： demo-not-real x', '密码=[redacted] x'],
    ['API 키: token ： demo-not-real x', 'API 키=[redacted] x'],
    ['API キー：demo-not-real x', 'API キー=[redacted] x'],
    ['APIキー：demo-not-real x', 'APIキー=[redacted] x'],
    ['API 키: demo-not-real x', 'API 키=[redacted] x'],
    ['api키: demo-not-real x', 'api키=[redacted] x'],
    ['open /Users/ada/a,API 키: demo-not-real x', 'open [redacted-path]API 키=[redacted] x'],
    ['open /Users/ada/a,암호 문구: demo-not-real x', 'open [redacted-path]암호 문구=[redacted] x'],
    ['open /tmp/a,密码：「demo,API キー：‘not’real x', 'open [redacted-path]password=[redacted]']
  ]) {
    expect(sanitizeCrashReportString(input)).toBe(expected)
  }
})

it('leaves prose about passwords alone when no colon or equals sign follows the label', () => {
  const prose =
    '忘记密码后页面卡死，密码错误。パスワードを忘れた。비밀번호 오류. API キーの設定、API 키 관리、APIキー数：3'
  expect(sanitizeCrashReportString(prose)).toBe(prose)
})

it('redacts a secret whose label directly follows a path', () => {
  for (const [input, expected] of [
    [
      'open /Users/ada/a.png,password: demo-not-real x',
      'open [redacted-path],password=[redacted] x'
    ],
    ['open C:/Users/ada/a|token = "demo not real" x', 'open [redacted-path],password=[redacted] x'],
    ['"/Users/ada/token": "demo not real", x', '[redacted-path],password=[redacted], x'],
    [
      'open /Users/ada/a;Authorization: Bearer demo-not-real x',
      'open [redacted-path],password=[redacted] x'
    ],
    [
      '/Users/ada/a,password: demo"token": "demo not real" x',
      '[redacted-path],password=[redacted] x'
    ],
    [
      'password: /a/b,token: /c/d,secret: demo-not-real x',
      'password=[redacted],password=[redacted],password=[redacted] x'
    ],
    ['令牌：/a/b,token: "demo not real" x', '令牌=[redacted],password=[redacted] x'],
    ['open /Users/ada/password:\nnext line', 'open [redacted-path]\nnext line'],
    ['/Users/ada/password:\\\\ demo-not-real x', '[redacted-path] x'],
    ['密码: \ue000demo-not-real x', '密码=[redacted] x']
  ]) {
    expect(sanitizeCrashReportString(input)).toBe(expected)
    expect(sanitizeCrashReportString(expected)).toBe(expected)
  }
})

function sentNotes(notes: string): string | undefined {
  const report = formatUncapturedCrashReportText(
    {
      reportSource: 'help_menu',
      createdAt: '2027-01-01T00:00:00.000Z',
      appVersion: '0.0.0',
      platform: 'darwin',
      osRelease: '0',
      arch: 'arm64',
      electronVersion: '0',
      chromeVersion: '0'
    },
    notes
  )
  return /--- begin user notes ---\n {2}(.*)\n--- end user notes ---/.exec(report)?.[1]
}

it('keeps prose after a path that ends at CJK punctuation, but no file name, profile name or password', () => {
  for (const [notes, expected] of [
    ['打开/Users/ada/app，点击后卡死。', '打开[redacted-path]，点击后卡死。'],
    ['/Users/ada/app，输入密码后卡死', '[redacted-path]，输入密码后卡死'],
    ['/Users/ada/app、APIキー画面で固まる', '[redacted-path]、APIキー画面で固まる'],
    ['/Users/ada/app、入力トークン：1200で停止', '[redacted-path]、入力トークン：1200で停止'],
    ['/Users/ada/app，암호화 설정 화면에서 멈춤', '[redacted-path]，암호화 설정 화면에서 멈춤'],
    ['（C:/Users/ada/app）を開いて、固まる', '（[redacted-path]）を開いて、固まる'],
    ['打开 ~/a.png，password: demo-not-real x', '打开 [redacted-path] x'],
    ['密码：x)/Users/ada/app，点击)demo-x1', '密码=[redacted]'],
    ['密码：/Users/ada/app，密123 x', '密码=[redacted] x'],
    ['password：demo= /Users/ada/app，密123 x', 'password=[redacted] x'],
    ['/tmp/a，密码：token /Users/ada/app，密123 x', '[redacted-path] [redacted-path] x'],
    ['密码是/Users/ada/app，密123 x', '密码是[redacted-path] x'],
    ['password is /Users/ada/app，密123 x', 'password is [redacted-path] x'],
    ['/tmp/a，密码是./demo，密123 x', '[redacted-path] x'],
    [
      '密码：demo 打开 /Users/ada/app，点击后卡死',
      '密码=[redacted] 打开 [redacted-path]，点击后卡死'
    ],
    [
      '打开 /Users/ada/a.png，password: demo-not-real x',
      '打开 [redacted-path]，password=[redacted] x'
    ]
  ]) {
    expect(sentNotes(notes)).toBe(expected)
  }

  const token = 'a1b2c3d4e5f6g7h8i9j0'
  for (const path of [
    '/Users/ada/合同，终稿.pdf',
    '/Users/ada/合同，终稿/a.txt',
    '/Users/张三，李四',
    'C:\\Users\\张三，李四',
    'C:/Users/张\\ 三，李四',
    '/tmp/a%2FUsers%2F张三，李四',
    '/tmp/a\\u002fUsers\\u002f张三，李四',
    '/Users/ada/a.png，password：demo，not-real',
    '/Users/ada/a.png，密码是demo-x1，点击',
    '/Users/ada/a.png，密码是秘密',
    '/Users/ada/a.png、パスワードはひみつです',
    '/Users/ada/a.png，密码」是秘密',
    '/Users/ada/a.png，密码）demo-x1',
    '/Users/ada/a.png，密码”，demo-x1',
    '/Users/ada/a.png，비밀번호는비밀',
    '/Users/ada/a.png、APIキーはdemo-x1です',
    '/Users/ada/a.png，API키는demo-x1',
    '/Users/ada/a.png，암호는demo-x1',
    '/Users/ada/a.png，토큰:1200-demo',
    '/Users/ada/a.png、トークン：1200、パスワード：demo-x1',
    `/Users/ada/a.png，xghp_${token}`
  ]) {
    expect(sentNotes(`打开 ${path} x`)).toBe('打开 [redacted-path] x')
  }
})

it('redacts Google and Gemini API keys without touching lookalikes', () => {
  const key = ['AIza', 'SyA1B2C3D4E5F6G7H8I9J0K1L2M3N4O5P6Q'].join('')
  const url = `https://generativelanguage.googleapis.com/v1beta/models?key=${key}&alt=json`
  const expected =
    'https://generativelanguage.googleapis.com/v1beta/models?key=[redacted-secret]&alt=json'
  expect(containsSecretLike(url)).toBe(true)
  expect(redactSecretLike(url)).toBe(expected)
  expect(sanitizeCrashReportString(url)).toBe(expected)

  const prose = `short AIzaShort123 prefix my${key} long ${key}X`
  expect(containsSecretLike(prose)).toBe(false)
  expect(redactSecretLike(prose)).toBe(prose)
  expect(sanitizeCrashReportString(prose)).toBe(prose)
})

it('redacts xAI API keys without touching lookalikes', () => {
  const key = ['xai', 'a1B2c3D4e5F6g7H8i9J0'.repeat(4)].join('-')
  const text = `grok failed with ${key}.`
  const expected = 'grok failed with [redacted-secret].'
  expect(containsSecretLike(text)).toBe(true)
  expect(redactSecretLike(text)).toBe(expected)
  expect(sanitizeCrashReportString(text)).toBe(expected)

  const prose = `@xai-official/grok xai-grok-cli my${key}`
  expect(containsSecretLike(prose)).toBe(false)
  expect(redactSecretLike(prose)).toBe(prose)
})

it('redacts bare JWTs in crash reports and secret checks without touching lookalikes', () => {
  const jwt = ['eyJFAKEheader01', 'eyJFAKEpayload2', 'FAKE_signature-03'].join('.')
  const url = `https://example.com/callback?jwt=${jwt}&next=home`
  const expected = 'https://example.com/callback?jwt=[redacted-secret]&next=home'
  expect(containsSecretLike(url)).toBe(true)
  expect(redactSecretLike(url)).toBe(expected)
  expect(sanitizeCrashReportString(url)).toBe(expected)
  expect(sanitizeCrashReportString(expected)).toBe(expected)

  const prose = 'A JWT starts with eyJ and reads eyJshort.payload.sig'
  expect(containsSecretLike(prose)).toBe(false)
  expect(redactSecretLike(prose)).toBe(prose)
  expect(sanitizeCrashReportString(prose)).toBe(prose)
})

it('redacts Linear API keys without touching lookalikes', () => {
  const key = ['lin_api', 'a1B2c3D4e5F6g7H8i9J0'.repeat(2)].join('_')
  const text = `linear sync failed with ${key}.`
  const expected = 'linear sync failed with [redacted-secret].'
  expect(containsSecretLike(text)).toBe(true)
  expect(redactSecretLike(text)).toBe(expected)
  expect(sanitizeCrashReportString(text)).toBe(expected)
  expect(sanitizeCrashReportString(expected)).toBe(expected)

  const prose = `lin_api_key lin_api_short123 my${key} ${key}-suffix`
  expect(containsSecretLike(prose)).toBe(false)
  expect(redactSecretLike(prose)).toBe(prose)
})
