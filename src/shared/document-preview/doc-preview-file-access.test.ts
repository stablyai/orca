import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import {
  DOC_PREVIEW_PATH_AUTHORIZATION_ERROR,
  openAuthorizedDocPreviewTarget
} from './doc-preview-file-access'

it('rejects a sibling whose realpath only differs by Unicode normalization', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-doc-preview-canonical-'))
  try {
    const nfc = join(root, 'caf\u00e9')
    const nfd = join(root, 'cafe\u0301')
    await mkdir(nfc, { recursive: true })
    await mkdir(nfd, { recursive: true })
    const entry = join(nfc, 'index.html')
    const sibling = join(nfd, 'index.html')
    await writeFile(entry, 'a')
    await writeFile(sibling, 'b')
    // Case-insensitive or normalizing filesystems merge the names, so there is no sibling to test.
    if ((await realpath(entry)) === (await realpath(sibling))) {
      return
    }
    await expect(
      openAuthorizedDocPreviewTarget({
        boundaryPath: nfc,
        entryPath: entry,
        implicitRootPath: null,
        authorizedRootPaths: [nfc],
        targetPath: sibling
      })
    ).rejects.toThrow(DOC_PREVIEW_PATH_AUTHORIZATION_ERROR)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
