import { describe, expect, it } from 'vitest'
import {
  createNormalizedToolInputDisplay,
  describeToolInput,
  toolFilePath
} from './native-chat-tool-summary'

describe('native-chat-tool-summary Grok target fields', () => {
  it('extracts target_file as label and clickable filePath for Grok read_file calls', () => {
    const input = { variant: 'ReadFile', target_file: '/workspace/src/app.ts' }
    expect(toolFilePath(input)).toBe('/workspace/src/app.ts')
    expect(describeToolInput(input)).toBe('/workspace/src/app.ts')
    expect(createNormalizedToolInputDisplay(input)).toMatchObject({
      label: '/workspace/src/app.ts',
      filePath: '/workspace/src/app.ts'
    })
  })

  it('uses target_directory as label without making a folder an open-file target', () => {
    const input = { variant: 'ListDir', target_directory: '/workspace/project' }
    expect(toolFilePath(input)).toBeNull()
    expect(describeToolInput(input)).toBe('/workspace/project')
    expect(createNormalizedToolInputDisplay(input)).toMatchObject({
      label: '/workspace/project',
      filePath: null
    })
  })

  it('preserves precedence of file_path, filePath, and directory over Grok target fields', () => {
    expect(
      toolFilePath({ file_path: '/workspace/primary.ts', target_file: '/workspace/fallback.ts' })
    ).toBe('/workspace/primary.ts')
    expect(
      describeToolInput({ directory: '/workspace/primary', target_directory: '/workspace/other' })
    ).toBe('/workspace/primary')
  })
})
