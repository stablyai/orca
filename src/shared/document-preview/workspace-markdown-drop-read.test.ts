import { mkdtemp, mkdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { readAuthorizedDocPreviewFile } from './doc-preview-file-access'

const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

it('rejects a distinct Unicode directory outside the canonical workspace boundary for drop previews', async ({
  skip
}) => {
  const parent = await mkdtemp(join(tmpdir(), 'orca-markdown-drop-'))
  roots.push(parent)
  const boundaryPath = join(parent, 'caf\u00e9')
  const other = join(parent, 'cafe\u0301')
  await mkdir(boundaryPath)
  await mkdir(other, { recursive: true })
  const [boundaryStat, otherStat] = await Promise.all([stat(boundaryPath), stat(other)])
  if (boundaryStat.dev === otherStat.dev && boundaryStat.ino === otherStat.ino) {
    skip('The filesystem treats canonically equivalent names as the same directory')
  }
  const targetPath = join(other, 'note.md')
  await writeFile(targetPath, 'outside')
  const request = {
    boundaryPath,
    entryPath: targetPath,
    targetPath,
    implicitRootPath: null,
    authorizedRootPaths: [],
    maxTextBytes: 1024,
    maxBinaryBytes: 1024,
    strictCanonicalBoundary: true as const
  }
  await expect(readAuthorizedDocPreviewFile(request)).rejects.toThrow(
    'doc_preview_path_unauthorized'
  )
})

it('returns the exact bounded Markdown text with a canonical-boundary proof', async () => {
  const boundaryPath = await mkdtemp(join(tmpdir(), 'orca-markdown-drop-'))
  roots.push(boundaryPath)
  const targetPath = join(boundaryPath, 'note.md')
  await writeFile(targetPath, '# Note\n\nText')
  const request = {
    boundaryPath,
    entryPath: targetPath,
    targetPath,
    implicitRootPath: null,
    authorizedRootPaths: [],
    maxTextBytes: 1024,
    maxBinaryBytes: 1024,
    strictCanonicalBoundary: true as const
  }
  await expect(readAuthorizedDocPreviewFile(request)).resolves.toEqual({
    content: '# Note\n\nText',
    isBinary: false,
    canonicalBoundaryVerified: true
  })
  await expect(readAuthorizedDocPreviewFile({ ...request, maxTextBytes: 2 })).rejects.toThrow(
    'file_too_large'
  )
})
