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

it('requires an envelope terminator outside the added file content', () => {
  const partial = '*** Begin Patch\n*** Add File: example\n+*** End Patch'
  const patch = `${partial}\n*** Add File: more\n+done\n*** End Patch`
  expect(beginPatchFirstPath(partial)).toBeNull()
  expect(unwrapBeginPatch({ cmd: `apply_patch <<'PATCH'\n${patch}\nPATCH` })).toBe(patch)
})
