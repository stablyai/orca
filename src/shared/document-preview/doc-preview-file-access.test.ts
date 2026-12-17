import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import {
  DOC_PREVIEW_PATH_AUTHORIZATION_ERROR,
  readAuthorizedDocPreviewFile
} from './doc-preview-file-access'

it('keeps passive source reads inside the worktree through links and Unicode-equivalent siblings', async () => {
  const scratch = await mkdtemp(join(await realpath(tmpdir()), 'orca-preview-'))
  try {
    const root = join(scratch, 'café')
    const other = join(scratch, 'café-other')
    const inside = join(root, 'config')
    await mkdir(inside, { recursive: true })
    await mkdir(other)
    await writeFile(join(inside, 'env.sh'), 'X=1')
    await writeFile(join(other, 'env.sh'), 'X=2')
    await symlink(inside, join(root, 'internal'), 'junction')
    await symlink(other, join(root, 'external'), 'junction')
    const read = (path: string) =>
      readAuthorizedDocPreviewFile({
        passiveSource: true,
        boundaryPath: root,
        entryPath: path,
        targetPath: path,
        implicitRootPath: null,
        authorizedRootPaths: [],
        maxTextBytes: 1024,
        maxBinaryBytes: 0
      })
    await expect(read(join(root, 'internal', 'env.sh'))).resolves.toMatchObject({ content: 'X=1' })
    await expect(read(join(root, 'external', 'env.sh'))).rejects.toThrow(
      DOC_PREVIEW_PATH_AUTHORIZATION_ERROR
    )
    if (process.platform !== 'win32') {
      const leaf = join(root, 'env.sh')
      await symlink(join(other, 'env.sh'), leaf)
      await expect(read(leaf)).rejects.toThrow(DOC_PREVIEW_PATH_AUTHORIZATION_ERROR)
    }
    const sibling = join(scratch, 'café'.normalize('NFD'))
    const created = await mkdir(sibling, { recursive: true })
    if (created) {
      await writeFile(join(sibling, 'env.sh'), 'X=3')
      await symlink(sibling, join(root, 'alternate'), 'junction')
      await expect(read(join(root, 'alternate', 'env.sh'))).rejects.toThrow(
        DOC_PREVIEW_PATH_AUTHORIZATION_ERROR
      )
    }
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
})
