import { expect, it } from 'vitest'
import {
  beginPatchFirstPath,
  editFilesFromBeginPatch,
  unwrapBeginPatch
} from './native-chat-begin-patch'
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

it('keeps the exact destination of a rename-only Codex patch', () => {
  const patch = '\n\nMoved to: /w/docs/install.md '
  const expected = { path: '/w/docs/install.md ', oldPath: '/w/setup.md', changeKind: 'renamed' }
  expect(editFilesFromPatchText(patch, '/w/setup.md', true)).toEqual([
    { ...expected, added: 0, removed: 0, truncated: false }
  ])
  expect(editFilesFromPatchText(patch, '/w/setup.md')).toMatchObject([{ ...expected, lines: [] }])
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

it('names every file of a counted patch wherever the wire cut it', () => {
  const paths = ['src/edited.ts', 'src/added name.ts', 'src/moved.ts']
  const patch = `diff --git a/src/edited.ts b/src/edited.ts
--- a/src/edited.ts
+++ b/src/edited.ts
@@ -1 +1 @@
-old
+new
diff --git a/src/added name.ts b/src/added name.ts
--- /dev/null
+++ b/src/added name.ts
@@ -0,0 +1,2 @@
+one
+two
diff --git a/src/moved.ts b/lib/moved.ts
--- a/src/moved.ts
+++ b/lib/moved.ts
@@ -1 +1 @@
-old
+new`
  const listed = new Set<string | undefined>()
  for (let end = patch.indexOf('@@') + 2; end < patch.length; end += 1) {
    const cut = `${patch.slice(0, end)}\n… (99999 bytes)`
    const files = editFilesFromPatchText(cut, '3 files', true, paths)
    listed.add(files?.map((file) => file.path).join())
    expect(files?.at(-1)).toMatchObject({ truncated: true })
  }
  expect([...listed]).toEqual([
    'src/edited.ts,src/added name.ts,src/moved.ts',
    'src/edited.ts,src/added name.ts,lib/moved.ts'
  ])
})

it('requires an envelope terminator outside the added file content', () => {
  const partial = '*** Begin Patch\n*** Add File: example\n+*** End Patch'
  const patch = `${partial}\n*** Add File: more\n+done\n*** End Patch`
  expect(beginPatchFirstPath(partial)).toBeNull()
  expect(unwrapBeginPatch({ cmd: `apply_patch <<'PATCH'\n${patch}\nPATCH` })).toBe(patch)
})

it('keeps a blank last line of an added file', () => {
  // Why: the final `+` row was read as a line ending, so the diff lost a line.
  const patch =
    '*** Begin Patch\n*** Add File: README.md\n+# Setup\n+\n+Run npm test.\n+\n*** End Patch'
  const [file] = editFilesFromBeginPatch(patch)
  expect(file?.lines.map((line) => [line.text, line.newLineNumber])).toEqual([
    ['# Setup', 1],
    ['', 2],
    ['Run npm test.', 3],
    ['', 4]
  ])
})
