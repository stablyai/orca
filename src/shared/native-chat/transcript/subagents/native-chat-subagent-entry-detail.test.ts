import { expect, it } from 'vitest'
import {
  subagentGivenName,
  subagentMessageText,
  subagentRoleLabel
} from './native-chat-subagent-entry-detail'

it('drops the whole address of a link whose address contains parentheses', () => {
  expect(
    subagentMessageText(
      'Updated [page.tsx](app/(marketing)/page.tsx), see [Orca](https://en.wikipedia.org/wiki/Orca_(disambiguation)).'
    )
  ).toBe('Updated page.tsx, see Orca.')
})

it('drops a ~~~ fence line with its info string, like a ``` one', () => {
  expect(subagentMessageText('Run:\n~~~bash\npnpm test\n~~~')).toBe('Run:\n\npnpm test')
})

it('drops Markdown marks but keeps a literal ~, * or __ outside code', () => {
  expect(
    subagentMessageText(
      '**Done** in ~5 min. ~~Old~~ report: ~/notes/report.md\n- 2 * 3, src/**/*.ts'
    )
  ).toBe('Done in ~5 min. Old report: ~/notes/report.md\n2 * 3, src/**/*.ts')
  expect(subagentMessageText('Moved **both\nfiles** to my__pkg__')).toBe(
    'Moved both\nfiles to my__pkg__'
  )
})

it('keeps fenced code as written', () => {
  expect(subagentMessageText('Added:\n```c\n#define PTR(a, b) *a ## b\n```\nand **ran** it')).toBe(
    'Added:\n\n#define PTR(a, b) *a ## b\n\nand ran it'
  )
})

it('names nothing for the host placeholder, keeps its ordinal, and leaves real names whole', () => {
  expect(['subagent', 'Subagent', ' subagent 2 '].map(subagentGivenName)).toEqual(['', '', '2'])
  expect(['github/issues', 'subagent row icon', 'subagents 2'].map(subagentGivenName)).toEqual([
    'github/issues',
    'subagent row icon',
    'subagents 2'
  ])
})

it('translates general-purpose role while leaving other roles and default unchanged', () => {
  const t = (key: string, fallback: string) =>
    key === 'components.native-chat.subagents.role.generalPurpose' ? '一般用途' : fallback
  expect(subagentRoleLabel('general-purpose')).toBe('General purpose')
  expect(subagentRoleLabel('general-purpose', t)).toBe('一般用途')
  expect(subagentRoleLabel('general_purpose', t)).toBe('一般用途')
  expect(subagentRoleLabel('General-Purpose', t)).toBe('General Purpose')
  expect(subagentRoleLabel('code-reviewer', t)).toBe('Code reviewer')
  expect(subagentRoleLabel('default', t)).toBeNull()
})
