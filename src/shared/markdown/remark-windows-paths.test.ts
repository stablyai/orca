import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { visit } from 'unist-util-visit'
import { expect, it } from 'vitest'
import { chatMarkdownRemarkPlugins } from './chat-markdown-pipeline'

const chat = unified().use(remarkParse).use(chatMarkdownRemarkPlugins)

function drawn(markdown: string): string[] {
  const parts: string[] = []
  visit(chat.parse(markdown), (node) => {
    if (node.type === 'link') {
      parts.push(node.url)
    } else if (node.type === 'text') {
      parts.push(node.value)
    }
  })
  return parts
}

// Without its separator, a link to `C:\repo\.github\ci.yml` opens a file that is not there.
it('keeps the separators of a Windows path that Markdown reads as escapes', () => {
  expect(drawn('[ci.yml](C:\\repo\\.github\\ci.yml:7) runs')).toEqual([
    'C:\\repo\\.github\\ci.yml:7',
    'ci.yml',
    ' runs'
  ])
  expect(drawn('[a](C:\\one two three four five six\\.orca\\a.png)')).toEqual([
    'C:\\one two three four five six\\.orca\\a.png',
    'a'
  ])
  expect(drawn('[tests](C:\\My Projects\\__tests__\\widget.test.ts:12)')).toEqual([
    'C:\\My Projects\\__tests__\\widget.test.ts:12',
    'tests'
  ])
  expect(drawn('[init](app\\models\\__init__.py) uses src\\__tests__\\x.ts')).toEqual([
    'app\\models\\__init__.py',
    'init',
    ' uses src\\__tests__\\x.ts'
  ])
  expect(drawn('[x](./src\\__tests__\\x.ts) uses ../../lib\\models\\__init__.py')).toEqual([
    './src\\__tests__\\x.ts',
    'x',
    ' uses ../../lib\\models\\__init__.py'
  ])
  expect(drawn('Use C:\\tmp with snake\\_case')).toEqual(['Use C:\\tmp with snake_case'])
  expect(drawn('See C:\\Users\\Ann Lee\\.codex\\__tests__\\a.ts and ~\\.ssh.')).toEqual([
    'See C:\\Users\\Ann Lee\\.codex\\__tests__\\a.ts and ~\\.ssh.'
  ])
  expect(drawn('_\\\\wsl.localhost\\Ubuntu\\home\\.env_')).toEqual([
    '\\\\wsl.localhost\\Ubuntu\\home\\.env'
  ])
  expect(drawn('snake\\_case, $MY\\_VAR, ~\\$5 and .\\*')).toEqual([
    'snake_case, $MY_VAR, ~$5 and .*'
  ])
  expect(drawn('Saved to C:\\out\\fig.png with $\\alpha$ = 0.05')).toEqual([
    'Saved to C:\\out\\fig.png with ',
    ' = 0.05'
  ])
  expect(drawn('日志在C:\\app\\.x\\log.txt，详见https://example.com/a')).toEqual([
    '日志在C:\\app\\.x\\log.txt，详见',
    'https://example.com/a',
    'https://example.com/a'
  ])
  expect(drawn('Keep *.log in C:\\logs\\* now')).toEqual(['Keep *.log in C:\\logs\\* now'])
  expect(drawn('Run del C:\\temp\\*.* now')).toEqual(['Run del C:\\temp\\*.* now'])
  expect(drawn('**C:\\Users\\dana\\**')).toEqual(['C:\\Users\\dana\\'])
  expect(drawn('Open %ProgramFiles(x86)%\\_Tools\\bin now')).toEqual([
    'Open %ProgramFiles(x86)%\\_Tools\\bin now'
  ])
  expect(drawn('%COMMONPROGRAMFILES(X86)%\\.cache')).toEqual(['%COMMONPROGRAMFILES(X86)%\\.cache'])
})

it('keeps the separator before a dotfile in a relative Windows path', () => {
  // Why: without an underscore, Markdown read `\.` as an escape and dropped the separator.
  expect(drawn('Check apps\\web\\.env.local and [open](apps\\web\\.env.local)')).toEqual([
    'Check apps\\web\\.env.local and ',
    'apps\\web\\.env.local',
    'open'
  ])
  expect(drawn('v1\\.2\\.3-beta.1')).toEqual(['v1.2.3-beta.1'])
})
