import { describe, expect, it } from 'vitest'
import { redactLocalPaths } from './slack-local-paths'

describe('redactLocalPaths', () => {
  it('keeps a remote URL whole, parentheses and all, beside a real local path', () => {
    const url = 'https://docs.example.com/view/(draft)/Users/ada/report.html'
    expect(redactLocalPaths(`${url} and /Users/ada/a.md`)).toBe(`${url} and a.md`)
    expect(redactLocalPaths(`[report](${url}) and /Users/ada/a.md`)).toBe(
      `[report](${url}) and a.md`
    )
    const nested = 'https://docs.example.com/view/((draft))/Users/ada/report.html'
    expect(redactLocalPaths(`[report](${nested}) and /Users/ada/a.md`)).toBe(
      `[report](${nested}) and a.md`
    )
    expect(redactLocalPaths('[  important  ](https://x.dev/a)')).toBe(
      '[  important  ](https://x.dev/a)'
    )
    expect(redactLocalPaths('![  chart  ](https://x.dev/a.png)')).toBe(
      '![  chart  ](https://x.dev/a.png)'
    )
  })

  it.each([
    ['FILE:///Users/ada/private/report.html', 'report.html'],
    ['[report](FiLe:///Users/ada/private/report.html)', 'report'],
    ['![chart](FILE:///tmp/private/chart.png)', 'chart'],
    ['<fIlE:///tmp/private/report.html|report>', 'report']
  ])('redacts file schemes regardless of case %#', (input, expected) => {
    expect(redactLocalPaths(input)).toBe(expected)
  })

  it.each([
    [
      '[report](https://example.com/r "Saved at /Users/ada/private/report.html")',
      '[report](https://example.com/r "Saved at report.html")'
    ],
    [
      "![chart](https://example.com/Users/ada/chart.png 'Saved at FILE:///tmp/private/chart.png') /tmp/next.md",
      "![chart](https://example.com/Users/ada/chart.png 'Saved at chart.png') next.md"
    ],
    [
      '[/Users/ada/report.html](https://example.com/r (Saved at /home/ada/private/report.html))',
      '[report.html](https://example.com/r (Saved at report.html))'
    ]
  ])(
    'redacts private paths in remote reference titles while keeping their destinations %#',
    (input, expected) => {
      expect(redactLocalPaths(input)).toBe(expected)
    }
  )

  it('reduces bare paths to the file name, in prose and code', () => {
    expect(
      redactLocalPaths(
        'Saved to /Users/ada/.orca/reports/x/report.html, also `~/notes/plan.md`.\n```\ncat /tmp/run/out.log\n```'
      )
    ).toBe('Saved to report.html, also `plan.md`.\n```\ncat out.log\n```')
  })

  it('never leaves a home folder or an empty name', () => {
    expect(redactLocalPaths('in /Users/ada and /home/ada/ and C:\\Users\\ada')).toBe(
      'in ~ and ~ and ~'
    )
    expect(redactLocalPaths('in /tmp.')).toBe('in tmp.')
    expect(redactLocalPaths('![](~/)')).toBe('~')
  })

  it('covers Windows profiles, /home and /private', () => {
    expect(redactLocalPaths('C:\\Users\\ada\\Desktop\\shot.png')).toBe('shot.png')
    expect(redactLocalPaths('at /home/ada/x/y.csv')).toBe('at y.csv')
    expect(redactLocalPaths('at /private/var/folders/ab/T/z.pdf')).toBe('at z.pdf')
  })

  it('leaves system paths, repo paths and URLs alone', () => {
    const text =
      'Run /usr/bin/env, edit src/main/Users/a.ts and docs/tmp/x.md, open https://x.dev/Users/ada/a.png or https://x.dev/?p=/Users/ada, and /etc/hosts.'
    expect(redactLocalPaths(text)).toBe(text)
  })

  it('keeps /users API routes, but no private path', () => {
    const text =
      "`GET /users/octocat/repos`, GET /users/42, | DELETE | `/users/me` |, /users?page=2, get('/users/:id'), /orgs/{org}/users/{id}/x"
    expect(redactLocalPaths(text)).toBe(text)
    expect(
      redactLocalPaths(
        'DELETE /Users/ada, DELETE /home/ada, GET /home/ada/x, GET /users/ada/x.ts, -v /users:/home/ada/y'
      )
    ).toBe('DELETE ~, DELETE ~, GET x, GET x.ts, -v y')
    expect(
      redactLocalPaths('GET /private/home/ada/clients, POST /volumes/acme/pay, /users/1234567/acme')
    ).toBe('GET clients, POST pay, acme')
    expect(
      redactLocalPaths('GET /users/ada/../acme/a, GET /users/ada/~/acme/b, /users/:id/../acme/c')
    ).toBe('GET a, GET b, c')
    expect(redactLocalPaths('GET /users/ada\\acme\\a, /users/:id/acme/b.txt')).toBe('GET a, b.txt')
    expect(redactLocalPaths(`GET /users/ada/${'folder/'.repeat(40)}x.txt`)).toBe('GET x.txt')
  })

  it('keeps a web page at /home, but no folder in /home', () => {
    const text = "`/home`, /home/, /home?tab=2. router.push('/home') 首页是 /home。 Open “/home”."
    expect(redactLocalPaths(text)).toBe(text)
    const folders = '/home/ada, /home/#ada, /home?next=/home/ada/x, file:///home'
    expect(redactLocalPaths(folders)).toBe('~, ~, x, home')
  })

  it('is stable when applied again', () => {
    const once = redactLocalPaths(
      '![a](/Users/ada/a.png) [b](~/b.md) <file:///tmp/c.txt> /home/ada/d.log `C:\\Users\\ada\\e.csv`'
    )
    expect(once).toBe('a b c.txt d.log `e.csv`')
    expect(redactLocalPaths(once)).toBe(once)
  })

  it('knows where a root ends and covers WSL homes, separators and titles', () => {
    expect(redactLocalPaths('/mnt/c/Users/ada/Desktop/shot.png')).toBe('shot.png')
    expect(redactLocalPaths('in /mnt/c/Users/ada')).toBe('in ~')
    expect(redactLocalPaths('/tmp.d and /Usersfoo/a stay')).toBe('/tmp.d and /Usersfoo/a stay')
    expect(redactLocalPaths('see /Users/ada/r/')).toBe('see r')
    expect(redactLocalPaths('![a](/Users/ada/a.png "A")')).toBe('a')
    expect(redactLocalPaths('![](</Users/ada/My Shots/a.png>)')).toBe('a.png')
    expect(redactLocalPaths('[deck](/Users/ada/My Docs/deck.pdf)')).toBe('deck')
    expect(redactLocalPaths('in /tmp. Then /tmp.d')).toBe('in tmp. Then /tmp.d')
  })

  it.each([
    ['see file:///C:/Users/ada/report.pdf ok', 'see report.pdf ok'],
    ['[report](file:///C:/Users/ada/report.pdf)', 'report'],
    ['![](FILE:///c:/Users/ada/shots/a.png)', 'a.png'],
    ['<file:///C:/Users/ada/r.html|the report>', 'the report'],
    ['in file:///C:/Users/ada', 'in ~']
  ])('redacts Windows file URLs with a slash before the drive %#', (input, expected) => {
    expect(redactLocalPaths(input)).toBe(expected)
  })

  it.each([
    [String.raw`Saved to \\wsl$\Ubuntu\home\ada\report.pdf.`, 'Saved to report.pdf.'],
    [String.raw`at \\wsl.localhost\Ubuntu\home\ada\Desktop\shot.png`, 'at shot.png'],
    ['see //wsl$/Ubuntu/home/ada/x.csv ok', 'see x.csv ok'],
    ['see //wsl.localhost/Ubuntu/tmp/out.log ok', 'see out.log ok'],
    ['see file://wsl.localhost/Ubuntu/home/ada/report.pdf ok', 'see report.pdf ok'],
    ['see file:////wsl$/Ubuntu/tmp/a.txt ok', 'see a.txt ok'],
    ['see FILE://WSL.LOCALHOST/Ubuntu/home/ada/report.pdf ok', 'see report.pdf ok'],
    [String.raw`in \\wsl$\Ubuntu\home\ada and \\wsl.localhost\Ubuntu\root`, 'in ~ and ~'],
    ['in file://wsl.localhost/Ubuntu/home/ada/', 'in ~'],
    [String.raw`[report](\\wsl$\Ubuntu\home\ada\report.pdf)`, 'report'],
    [String.raw`![](<\\wsl.localhost\Ubuntu\home\ada\My Shots\a.png>)`, 'a.png'],
    ['<file://wsl.localhost/Ubuntu/home/ada/r.html|the report>', 'the report'],
    [String.raw`<\\wsl$\Ubuntu\home\ada\r.html>`, 'r.html'],
    ['`\\\\wsl.localhost\\Ubuntu\\home\\ada\\plan.md`', '`plan.md`'],
    [String.raw`see \\wsl$\Ubuntu\home\ada\My Docs\secret.txt now`, 'see secret.txt now'],
    [
      String.raw`at \\wsl$\Ubuntu\mnt\Alice (Work)\private\report.txt, https://x.dev/a`,
      'at report.txt, https://x.dev/a'
    ],
    [String.raw`\\wsl$\Ubuntu\tmp\a.txt https://x.dev/b/c`, 'a.txt https://x.dev/b/c'],
    [`(${String.raw`\\wsl$\Ubuntu\tmp\a.txt`})\nnext/line`, '(a.txt)\nnext/line'],
    [String.raw`(\\wsl$\Ubuntu\home\ada)`, '(~)'],
    [String.raw`(see \\wsl$\Ubuntu\home\ada).`, '(see ~).'],
    [String.raw`x \\wsl$\Ubuntu\root) y`, 'x ~) y'],
    [String.raw`at \\wsl$\Ubuntu\mnt\Alice (Work)\a.txt)`, 'at a.txt)'],
    [String.raw`open \\wsl$\Ubuntu\ now`, 'open Ubuntu now'],
    ['\\\\wsl$\\Ubuntu\\', 'Ubuntu']
  ])('redacts Windows WSL UNC paths and file URLs %#', (input, expected) => {
    expect(redactLocalPaths(input)).toBe(expected)
    expect(redactLocalPaths(expected)).toBe(expected)
  })

  it.each([
    ['/c/Users/morgan/repo/a.ts', 'a.ts'],
    ['in /c/Users/morgan', 'in ~'],
    ['/cygdrive/c/Users/morgan/a.ts', 'a.ts'],
    ['in /cygdrive/c/Users/morgan', 'in ~'],
    [String.raw`c:\users\morgan\a.ts`, 'a.ts'],
    [String.raw`in c:\users\morgan`, 'in ~'],
    ['/users/morgan/a.ts', 'a.ts'],
    ['in /users/morgan', 'in ~'],
    ['file://localhost/Users/morgan/a.ts', 'a.ts'],
    ['in file://localhost/Users/morgan', 'in ~'],
    ['file://localhost/C:/Users/morgan/a.ts', 'a.ts'],
    ['file:/Users/morgan/a.ts', 'a.ts'],
    ['in file:/Users/morgan', 'in ~'],
    ['cmd -I/Users/morgan/include', 'cmd -Iinclude'],
    ['cc -o/Users/morgan/out a.c', 'cc -oout a.c'],
    [String.raw`cl -IC:\Users\morgan\include`, 'cl -Iinclude'],
    ['gcc -I~/include -L/opt/morgan/lib', 'gcc -Iinclude -Llib'],
    [String.raw`\\fileserver\share\morgan\a.ts`, 'a.ts'],
    ['//fileserver/share/morgan/a.ts', 'a.ts'],
    ['file://fileserver/share/morgan/a.ts', 'a.ts'],
    [String.raw`\\wsl.localhost.example.com\Ubuntu\a.txt`, 'a.txt'],
    [String.raw`D:\work\morgan\repo\a.ts`, 'a.ts'],
    ['D:/work/morgan/repo/a.ts', 'a.ts'],
    ['/mnt/d/work/morgan/a.ts', 'a.ts'],
    ['/opt/morgan/app/config.yaml', 'config.yaml'],
    ['/Volumes/Work/morgan/a.ts', 'a.ts'],
    ['/var/www/morgan/index.html', 'index.html'],
    ['~morgan/a.ts', 'a.ts'],
    ['in ~morgan/', 'in ~'],
    [String.raw`C:\Documents and Settings\morgan\a.ts`, 'a.ts'],
    [String.raw`in C:\Documents and Settings\morgan`, 'in ~'],
    [String.raw`[report](\\fileserver\share\morgan\a.ts)`, 'report'],
    [String.raw`![chart](\\fileserver\share\morgan\chart.png)`, 'chart'],
    ['[report](file://fileserver/share/morgan/a.ts)', 'report'],
    ['[report](//wsl$/Ubuntu/home/morgan/a.ts)', 'report']
  ])(
    'redacts Git Bash, lowercase, localhost file URL, glued-flag, UNC, and non-home roots %#',
    (input, expected) => {
      expect(redactLocalPaths(input)).toBe(expected)
      expect(redactLocalPaths(expected)).toBe(expected)
      expect(expected).not.toContain('morgan')
    }
  )
})

describe('redactLocalPaths after a URL in Chinese and Japanese text', () => {
  it.each([
    [
      '详情见https://example.com/a，文件在/Users/ada/secret/b.md',
      '详情见https://example.com/a，文件在b.md'
    ],
    ['（https://example.com/a）/home/ada', '（https://example.com/a）~'],
    [
      String.raw`「https://example.com/a」はC:\Users\Ada Lovelace\b.md`,
      '「https://example.com/a」はb.md'
    ],
    [
      '详情见https://example.com/a，日志在/tmp/log.txt，PR是https://github.com/o/r/pull/5',
      '详情见https://example.com/a，日志在log.txt，PR是https://github.com/o/r/pull/5'
    ],
    ['“https://example.com/a”和/Users/ada/b.md', '“https://example.com/a”和b.md'],
    // Read as one path, this would show the second path's account name.
    [String.raw`https://example.com/a，\\wsl$\Ubuntu\x /Users/ada`, 'https://example.com/a，x ~']
  ])('hides a path that follows the punctuation after a URL %#', (input, expected) => {
    expect(redactLocalPaths(input)).toBe(expected)
  })

  it('keeps URLs that hold such text, and whole link destinations', () => {
    const text =
      'https://ja.wikipedia.org/wiki/ジョン・スミス https://zh.wikipedia.org/wiki/北京（城市） https://example.com/wiki/北京/home/ada https://example.com/…/home/ada https://example.com/L’été/home/ada https://example.com/a，[my docs](https://example.com/图，一/home/ada) https://example.com/a[my docs](         https://example.com/图，一/home/ada)'
    expect(redactLocalPaths(text)).toBe(text)
  })
})

describe('redactLocalPaths with a spaced user-profile name', () => {
  it.each([
    [String.raw`Saved to C:\Users\John Smith\Documents\secret.txt now`, 'Saved to secret.txt now'],
    [String.raw`C:\Users\John Middle Smith\Documents\secret.txt`, 'secret.txt'],
    [String.raw`/Users/bob C:\Users\John Smith\Documents\secret.txt`, '~ secret.txt'],
    [String.raw`C:\Users\bob path=C:\Users\John\secret.txt`, '~ path=secret.txt'],
    [String.raw`C:\Users\bob TCP/IP notes`, '~ TCP/IP notes'],
    [String.raw`\\wsl$\Ubuntu\home\John Smith\repo\file.ts`, 'file.ts'],
    [String.raw`C:\Users\Jane Doe\file.txt`, 'file.txt'],
    ['Look in "C:\\Users\\John Smith\\"', String.raw`Look in "~ Smith\"`],
    [String.raw`cd C:\Users\bob; .\build.ps1`, String.raw`cd ~; .\build.ps1`],
    [String.raw`cp C:\Users\bob src\index.ts`, String.raw`cp ~ src\index.ts`]
  ])('reduces the whole profile path %#', (input, expected) => {
    expect(redactLocalPaths(input)).toBe(expected)
    expect(redactLocalPaths(expected)).toBe(expected)
  })
})

describe('redactLocalPaths with spaced folders in bare prose', () => {
  it.each([
    ['see /Users/ada/My Docs/secret.txt now', 'see secret.txt now'],
    [String.raw`at C:\Users\Ada Lovelace\My Documents\report.pdf.`, 'at report.pdf.'],
    ['/Users/ada/My Docs/my file.pdf and next', 'my file.pdf and next'],
    ['~/Library/Application Support/orca/x.log', 'x.log'],
    [String.raw`C:\Program Files\Orca\a.exe`, 'a.exe'],
    ['cp /Users/ada/a.txt /Users/ada/b.txt', 'cp a.txt b.txt'],
    ['/Users/ada/repo origin/main is ahead', 'repo origin/main is ahead'],
    ['/tmp/a.txt src/x.ts', 'a.txt src/x.ts'],
    ['/Users/ada/a.txt and/or more', 'a.txt and/or more'],
    ['at /Users/ada/auth.ts:42 Login/logout', 'at auth.ts:42 Login/logout'],
    ['cat /Users/ada/app.properties Docs/guide.md', 'cat app.properties Docs/guide.md'],
    ['cp /tmp/build Docs/guide.md', 'cp build Docs/guide.md'],
    ['diff /tmp/Old Docs/guide.md', 'diff Old Docs/guide.md'],
    [String.raw`copy C:\build Docs\guide.md`, String.raw`copy build Docs\guide.md`],
    ['open "/Users/ada/Acme Corp/plan.pdf" now', 'open "plan.pdf" now'],
    ['at /Volumes/Old Mac/Users/ada/x.txt', 'at x.txt'],
    ['at /Volumes/Old Mac/Users/Ada Lovelace/x.txt', 'at x.txt'],
    [String.raw`at D:\User Profiles\ada\x.txt`, 'at x.txt'],
    [String.raw`at D:\User Profiles\Ada Lovelace\x.txt`, 'at x.txt']
  ])('drops the folders and keeps the words around them %#', (input, expected) => {
    expect(redactLocalPaths(input)).toBe(expected)
  })
})

describe('redactLocalPaths before Chinese and Japanese text', () => {
  it.each([
    [
      '改了 /Users/ada/app/a.ts、/Users/ada/app/b.ts、/Users/ada/app/c.ts 三个文件',
      '改了 a.ts、b.ts、c.ts 三个文件'
    ],
    ['代码在 /Users/ada/app，登录/注册没过', '代码在 app，登录/注册没过'],
    [
      '代码在 /Users/ada/app，测试没有通过，不要部署；登录/注册页面还在用旧的index.html',
      '代码在 app，测试没有通过，不要部署；登录/注册页面还在用旧的index.html'
    ],
    [
      '/Users/ada/app：修改了src/a.ts、src/b.ts和src/c.ts',
      'app：修改了src/a.ts、src/b.ts和src/c.ts'
    ],
    [
      '脚本在 /Users/ada/app，先执行../setup.sh，再执行./run.sh',
      '脚本在 app，先执行../setup.sh，再执行./run.sh'
    ],
    [
      '项目在 /Users/ada/app，打开127.0.0.1:3000/index.html',
      '项目在 app，打开127.0.0.1:3000/index.html'
    ],
    ['レポートは（/tmp/run/report.md）承認/却下', 'レポートは（report.md）承認/却下'],
    ['请看/Users/ada/out/a.ts:12里的登录/注册', '请看a.ts:12里的登录/注册'],
    [String.raw`C:\Users\ada\a.md、\\wsl$\Ubuntu\home\ada\b.md，登录/注册`, 'a.md、b.md，登录/注册']
  ])('keeps the words after a path %#', (input, expected) => {
    expect(redactLocalPaths(input)).toBe(expected)
    expect(redactLocalPaths(expected)).toBe(expected)
  })

  it.each([
    ['/Users/李四，ada/x.md', 'x.md'],
    ['/Volumes/Mac/Users/李四，ada/x.md', 'x.md'],
    ['/tmp/a.b，c/Users/ada/x.md', 'x.md'],
    [String.raw`\\wsl$\Ubuntu\tmp\a.md，/home/Ada Lovelace/x.md`, 'x.md'],
    [String.raw`\\wsl$\Ubuntu\tmp\a.md，/home/Ada (Lovelace)/x.md`, 'x.md'],
    ['/Users/ada/报告（终稿）/x.md', 'x.md'],
    ['见 /Users/ada/客户，机密/计划。旧/x.md，登录/注册没过', '见 x.md，登录/注册没过'],
    [String.raw`D:\客户、机密\x.md、/tmp/报告：终稿/y.md`, 'x.md、y.md'],
    ['`/Users/ada/v1.0，终稿/x.md`', '`x.md`'],
    ['`cat /Users/ada/客户，机密/计划/x.md`', '`cat x.md`'],
    ['"/Users/ada/a.md、/Users/ada/客户，机密/x.md"', '"a.md、x.md"'],
    [String.raw`"C:\Users\ada\notes.md中文\private\x.txt"`, '"x.txt"']
  ])('still hides account names and folders that hold such punctuation %#', (input, expected) => {
    expect(redactLocalPaths(input)).toBe(expected)
  })
})
