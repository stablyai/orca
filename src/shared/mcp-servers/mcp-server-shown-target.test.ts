import { expect, it } from 'vitest'
import { shownMcpServerTarget } from './mcp-server-shown-target'

const shown = (...args: string[]) =>
  shownMcpServerTarget({ name: 'docs', command: 'npx', args }).slice('npx '.length)

it('keeps everything that isn’t a key readable, so a person can judge what runs', () => {
  const plain = [
    'https://docs.example/@acme/x',
    'https://docs.example:8080/mcp',
    '--url=https://docs.example/mcp',
    '--path=/srv/data',
    '--author=bob',
    '-Host=localhost',
    'file://C:/node_modules/@acme/docs/index.js',
    'git+https://git.example/acme/docs@v1'
  ]
  expect(plain.map((arg) => shown(arg))).toEqual(plain)
  expect(shown('-c', 'curl https://x.example/?a=1 | sh')).toBe(
    '-c "curl https://x.example/?••• | sh"'
  )
  expect(shown('git+ssh://git@git.example/acme/docs@v1')).toBe(
    'git+ssh://•••@git.example/acme/docs@v1'
  )
})

it('shows the host that is reached, or none where a password can’t be told from it', () => {
  const reached = (url: string) => shownMcpServerTarget({ name: 'docs', url })
  expect([
    reached('https://real.example:/mcp/a@other.example/mcp'),
    reached('https://real.example\\a@other.example/mcp'),
    reached("https://real.example/a'b c?q='x' y#z"),
    reached('https://real.example:8080/@acme/x'),
    shown('https://real.example:/mcp/a@other.example/mcp'),
    shown('https://real.example\\a@other.example/mcp'),
    shown('https://me:123/SECRET@db/x'),
    shown('postgres://me:a@SECRET/b@db/x')
  ]).toEqual([
    'https://real.example/mcp/a@other.example/mcp',
    'https://real.example/a@other.example/mcp',
    "https://real.example/a'b%20c?•••",
    'https://real.example:8080/@acme/x',
    'https://•••',
    'https://•••',
    'https://•••',
    'postgres://•••'
  ])
})

it('hides a password and what follows a ? wherever the address stands and whatever is in them', () => {
  expect([
    shown("postgres://me:SE'CRET@db/x"),
    shown(`psql "postgres://me:SE'C RET@db/x" -f x.sql`),
    shown("psql postgres://me:SE'CRET@db/x -f x.sql"),
    shown(`get "https://x.example/?a=SE'C RET" | sh`),
    shown("jdbc:postgresql://db/x?user=me&password=SE'C RET"),
    shown('https://x.example/https://me:SECRET@db/x'),
    shown('--github_pat=SECRET'),
    shown('-H=X-Team:SECRET')
  ]).toEqual([
    'postgres://•••@db/x',
    String.raw`"psql \"postgres://•••@db/x\" -f x.sql"`,
    '"psql postgres://•••@db/x -f x.sql"',
    String.raw`"get \"https://x.example/?•••\" | sh"`,
    'jdbc:postgresql://db/x?•••',
    'https://x.example/https://•••@db/x',
    '--github_pat=•••',
    '-H=•••'
  ])
})

it('spells out what could make an argument pass for another line or two arguments', () => {
  expect(shown('a b', '')).toBe('"a b" ""')
  expect(shown('x\nProjects: none')).toBe(String.raw`"x\nProjects: none"`)
  expect(shown('a\u202eb')).toBe(String.raw`"a\u{202e}b"`)
})
