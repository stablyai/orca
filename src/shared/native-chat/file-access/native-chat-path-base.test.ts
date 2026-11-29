import { expect, it } from 'vitest'
import { nativeChatPathBase } from './native-chat-path-base'

it.each([
  { workspace: '/repo', launch: '/repo/pkg/app', expected: '/repo/pkg/app' },
  { workspace: '/repo', launch: '/repo/', expected: null },
  {
    workspace: '/Users/me/.orca/bots/scout',
    launch: '/Users/me/Developer/我的 项目',
    expected: '/Users/me/Developer/我的 项目'
  },
  {
    workspace: 'C:\\Users\\Me\\.orca\\bots\\scout',
    launch: 'c:\\users\\me\\.orca\\bots\\scout\\',
    expected: null
  },
  {
    workspace: 'C:\\Users\\Me\\.orca\\bots\\scout',
    launch: 'D:\\Projects\\测试 App',
    expected: 'D:\\Projects\\测试 App'
  }
])(
  'resolves a chat’s relative paths from its launch folder when distinct from the workspace: %j',
  ({ workspace, launch, expected }) => {
    expect(nativeChatPathBase(workspace, launch)).toBe(expected)
  }
)
