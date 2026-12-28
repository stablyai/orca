import { describe, expect, it } from 'vitest'
import { EditorViewRecord } from './workspace-layout-editor-file-params'
import { LayoutApplyParams } from './workspace-layout-params'

const CROSS_WORKSPACE_FILE = {
  worktreeId: 'repo-b::/work/task/repo-b',
  filePath: '/work/task/repo-b/src/index.ts',
  relativePath: 'src/index.ts',
  language: 'typescript'
}

describe('EditorViewRecord', () => {
  it('accepts mode edit without conflict for cross-workspace editor tabs', () => {
    const viewRecord = {
      view: { mode: 'edit' as const },
      file: CROSS_WORKSPACE_FILE
    }

    expect(EditorViewRecord.parse(viewRecord)).toEqual(viewRecord)
    expect(
      LayoutApplyParams.parse({
        command: {
          type: 'openEditorTab',
          workspace: 'repo-a::/work/task',
          tabId: 'tab-1',
          fileId: CROSS_WORKSPACE_FILE.filePath,
          contentType: 'editor',
          view: viewRecord
        }
      })
    ).toMatchObject({
      command: {
        type: 'openEditorTab',
        view: viewRecord
      }
    })
  })

  it('accepts mode edit with a valid conflict record', () => {
    const viewRecord = {
      view: {
        mode: 'edit' as const,
        conflict: {
          kind: 'conflict-editable' as const,
          conflictKind: 'both_modified' as const,
          conflictStatus: 'unresolved' as const,
          conflictStatusSource: 'git' as const
        }
      },
      file: CROSS_WORKSPACE_FILE
    }

    expect(EditorViewRecord.parse(viewRecord)).toEqual(viewRecord)
  })

  it.each([null, 'conflict', [], 42, true])(
    'rejects mode edit with invalid conflict value %p',
    (conflict) => {
      expect(
        EditorViewRecord.safeParse({
          view: { mode: 'edit', conflict },
          file: CROSS_WORKSPACE_FILE
        }).success
      ).toBe(false)
    }
  )
})
