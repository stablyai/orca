import { expect, it } from 'vitest'
import { toSameFolderFileLinkHref } from './file-link-location'

it('makes same-folder dotfile line links relative before Markdown sanitization', () => {
  expect(toSameFolderFileLinkHref('.gitignore:3')).toBe('./.gitignore:3')
})
