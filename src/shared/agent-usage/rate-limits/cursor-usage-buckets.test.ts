import { describe, expect, it } from 'vitest'
import { CURSOR_MODELS_BUCKET_NAME, formatCursorUsageBucketLabel } from './cursor-usage-buckets'

describe('formatCursorUsageBucketLabel', () => {
  it('keeps English output byte-identical by default and translates Cursor Models with t', () => {
    const t = (key: string, fallback: string) =>
      key === 'statusBar.usage.cursorModelsPool' ? 'Cursor 模型' : fallback
    expect(formatCursorUsageBucketLabel(CURSOR_MODELS_BUCKET_NAME)).toBe('Cursor Models')
    expect(formatCursorUsageBucketLabel(CURSOR_MODELS_BUCKET_NAME, t)).toBe('Cursor 模型')
    expect(formatCursorUsageBucketLabel('Other Models', t)).toBe('Other Models')
  })
})
