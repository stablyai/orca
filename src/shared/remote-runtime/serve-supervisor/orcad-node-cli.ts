import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  ORCAD_CLI_ENTRY_FILENAME,
  ORCAD_CLI_MAIN_FILENAME,
  ORCAD_CLI_MCP_FILENAME,
  ORCAD_CLI_PACKAGE_FILENAME
} from '../orcad-distribution/orcad-artifacts'

function digest(value: unknown): string | undefined {
  if (value === undefined) {
    return undefined
  }
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) {
    throw new Error('Invalid Orca CLI digest.')
  }
  return value
}

async function readCliDigests(dir: string, standalone: boolean) {
  const text = await readFile(join(dir, ORCAD_CLI_PACKAGE_FILENAME), 'utf8').catch(
    (error: NodeJS.ErrnoException) => {
      // Legacy standalone executables may ship without a JavaScript CLI.
      if (standalone && error.code === 'ENOENT') {
        return '{}'
      }
      throw error
    }
  )
  const pkg: unknown = JSON.parse(text)
  if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) {
    throw new Error('Invalid Orca CLI package metadata.')
  }
  const entry = digest('cliEntrySha256' in pkg ? pkg.cliEntrySha256 : undefined)
  const main = digest('cliMainSha256' in pkg ? pkg.cliMainSha256 : undefined)
  const mcp = digest('cliMcpSha256' in pkg ? pkg.cliMcpSha256 : undefined)
  if ((entry === undefined) !== (mcp === undefined) || (mcp && !main)) {
    throw new Error('Incomplete Orca CLI digests.')
  }
  return { entry, main, mcp }
}

async function verifySlot(
  dir: string,
  standalone: boolean,
  expected?: Awaited<ReturnType<typeof readCliDigests>>
): Promise<boolean> {
  try {
    const { entry, main, mcp } = await readCliDigests(dir, standalone)
    if (expected && (expected.entry !== entry || expected.main !== main || expected.mcp !== mcp)) {
      return false
    }
    for (const [file, hash] of [
      [ORCAD_CLI_ENTRY_FILENAME, entry],
      [ORCAD_CLI_MAIN_FILENAME, main],
      [ORCAD_CLI_MCP_FILENAME, mcp]
    ] as const) {
      if (
        hash &&
        createHash('sha256')
          .update(await readFile(join(dir, file)))
          .digest('hex') !== hash
      ) {
        return false
      }
    }
    return true
  } catch {
    return false
  }
}

export function hasCompleteNodeCli(dir: string, standalone = false): Promise<boolean> {
  return verifySlot(dir, standalone)
}

export async function matchesLocalNodeCli(
  source: string,
  slot: string,
  standalone = false
): Promise<boolean> {
  // Only the incoming release can distinguish a legacy CLI from a stripped cache.
  return verifySlot(slot, standalone, await readCliDigests(source, standalone))
}
