import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { resolveTaskFolderStartCwd } from './task-folder-nested-members'

const root = path.resolve('/tmp/task')
const anchor = path.join(root, 'meta')

describe('resolveTaskFolderStartCwd', () => {
  it('uses the task root without nested members', () => {
    const members = [{ checkoutPath: anchor }, { checkoutPath: path.join(root, 'api') }]
    expect(resolveTaskFolderStartCwd(root, members, anchor)).toBe(root)
  })

  it('does not treat a sibling that shares the anchor name prefix as nested', () => {
    expect(resolveTaskFolderStartCwd(root, [{ checkoutPath: `${anchor}-api` }], anchor)).toBe(root)
  })

  it('uses the anchor checkout when a member is nested inside it', () => {
    const members = [{ checkoutPath: path.join(anchor, 'repos', 'api') }]
    expect(resolveTaskFolderStartCwd(root, members, anchor)).toBe(anchor)
  })
})
