import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { hasCompleteNodeCli, matchesLocalNodeCli } from './orcad-node-cli'

it('rejects malformed CLI metadata without treating a bad release as a cache miss', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-node-cli-'))
  try {
    await mkdir(join(dir, 'out'))
    for (const text of [
      '{',
      'null',
      '[]',
      '1',
      JSON.stringify({ cliMainSha256: null }),
      JSON.stringify({ cliEntrySha256: 'a'.repeat(64), cliMainSha256: 'a'.repeat(64) }),
      JSON.stringify({ cliMcpSha256: 'a'.repeat(64), cliMainSha256: 'a'.repeat(64) }),
      JSON.stringify({ cliMcpSha256: 'a'.repeat(64), cliEntrySha256: 'a'.repeat(64) }),
      JSON.stringify({ cliMainSha256: 'a'.repeat(63) }),
      JSON.stringify({ cliMcpSha256: 'a'.repeat(64) }),
      JSON.stringify({ cliMainSha256: 'a'.repeat(64), cliMcpSha256: 'z'.repeat(64) })
    ]) {
      await writeFile(join(dir, 'out/package.json'), text)
      expect(await hasCompleteNodeCli(dir)).toBe(false)
      await expect(matchesLocalNodeCli(dir, dir)).rejects.toThrow()
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
