import { expect, it } from 'vitest'
import { beginPatchFirstPath, unwrapBeginPatch } from './native-chat-begin-patch'
import { editFilesFromPatchText } from './native-chat-edit-patch-files'

it('matches C-quoted paths and a rename destination to the changed files', () => {
  const patch = String.raw`diff --git "a/\303\251.ts" "b/\303\251.ts"
--- "a/\303\251.ts"
+++ "b/\303\251.ts"
@@ -1 +1 @@
-old
+new
diff --git a/old name "b/next\tname"
similarity index 100%
rename from old name
rename to "next\tname"`

  const files = editFilesFromPatchText(patch, '2 files', true, ['é.ts', 'old name'])
  expect(files?.map(({ path, oldPath, changeKind }) => [path, oldPath, changeKind])).toEqual([
    ['é.ts', null, 'edited'],
    ['next\tname', 'old name', 'renamed']
  ])
})

it('keeps complete names containing a second b/ separator when there are no text hunks', () => {
  const patch = `diff --git a/source b/new b/file
similarity index 100%
rename from source
rename to new b/file
diff --git a/added b/empty b/added b/empty
new file mode 100644
index 0000000..e69de29`

  const files = editFilesFromPatchText(patch, '2 files', true, ['source', 'added b/empty'])
  expect(files?.map(({ path, oldPath, changeKind }) => [path, oldPath, changeKind])).toEqual([
    ['new b/file', 'source', 'renamed'],
    ['added b/empty', null, 'added']
  ])
})

it('requires an envelope terminator outside the added file content', () => {
  const partial = '*** Begin Patch\n*** Add File: example\n+*** End Patch'
  const patch = `${partial}\n*** Add File: more\n+done\n*** End Patch`
  expect(beginPatchFirstPath(partial)).toBeNull()
  expect(unwrapBeginPatch({ cmd: `apply_patch <<'PATCH'\n${patch}\nPATCH` })).toBe(patch)
})

it('reports a rename-only Codex patch as a renamed file', () => {
  // Why: a move with no content change has no hunks, so the file vanished from Changed files.
  const patch = '\n\nMoved to: /w/docs/install.md'
  const expected = { path: '/w/docs/install.md', oldPath: '/w/setup.md', changeKind: 'renamed' }
  expect(editFilesFromPatchText(patch, '/w/setup.md', true)).toEqual([
    { ...expected, added: 0, removed: 0, truncated: false }
  ])
  expect(editFilesFromPatchText(patch, '/w/setup.md')).toMatchObject([{ ...expected, lines: [] }])
})
