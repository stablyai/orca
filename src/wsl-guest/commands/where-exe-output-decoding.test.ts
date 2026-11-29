import { expect, it } from 'vitest'
import { decodeWhereExeOutput } from './where-exe-output-decoding'

it('decodes a non-ASCII where.exe path with the OEM code page, leaving UTF-8 untouched', async () => {
  // Bytes from #52111: a hidden zh-CN where.exe printing a folder named 测试 in GBK.
  const path = 'C:\\Users\\测试\\claude.cmd'
  const gbkFolder = [0xb2, 0xe2, 0xca, 0xd4]
  const gbk = Buffer.from([
    ...Buffer.from('C:\\Users\\'),
    ...gbkFolder,
    ...Buffer.from('\\claude.cmd')
  ])
  const readCodePage = async (): Promise<string> => '936'

  expect(await decodeWhereExeOutput(gbk, readCodePage)).toBe(path)
  expect(await decodeWhereExeOutput(Buffer.from(path, 'utf8'), readCodePage)).toBe(path)
})
