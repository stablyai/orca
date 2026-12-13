import { errnoCodeOrUnknown } from '../errors/errno-code'
import { createHash, randomUUID } from 'node:crypto'
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  writeFile
} from 'node:fs/promises'
import path from 'node:path'
import { withColab } from './colab-client'

export type ColabAccount = { id: string; label: string; email: string }
export type ColabUsage = {
  balance: number
  unitsPerHour: number
  runtimes: number
  checkedAt: string
}
type SavedAccount = ColabAccount & { credentials: string }

export async function atomicJson(file: string, data: unknown) {
  const tmp = `${file}.${randomUUID()}`
  try {
    await writeFile(tmp, JSON.stringify(data), { mode: 0o600, flag: 'wx' })
    await rename(tmp, file)
  } finally {
    await rm(tmp, { force: true })
  }
}

function accountFile(base: string, id: string) {
  if (!/^[a-f0-9]{64}$/.test(id)) {
    throw new Error('Invalid Colab account ID.')
  }
  return path.join(base, 'accounts', `${id}.json`)
}

export async function getAccount(base: string, id: string): Promise<SavedAccount> {
  return JSON.parse(await readFile(accountFile(base, id), 'utf8'))
}

export async function listAccounts(base: string): Promise<ColabAccount[]> {
  const dir = path.join(base, 'accounts')
  const files = await readdir(dir).catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT') {
      return []
    }
    throw e
  })
  const accounts = await Promise.all(
    files
      .filter((f) => /^[a-f0-9]{64}\.json$/.test(f))
      .map(async (f) => {
        try {
          const { id, label, email } = await getAccount(base, f.slice(0, -5))
          return { id, label, email }
        } catch (e) {
          if (errnoCodeOrUnknown(e) === 'ENOENT') {
            return null
          }
          throw e
        }
      })
  )
  return accounts
    .filter((a): a is ColabAccount => a !== null)
    .sort((a, b) => a.label.localeCompare(b.label) || a.email.localeCompare(b.email))
}

export async function withColabAccount<T>(
  base: string,
  credentials: string,
  task: Parameters<typeof withColab<T>>[2]
) {
  await mkdir(base, { recursive: true, mode: 0o700 })
  const dir = await mkdtemp(path.join(base, 'account-op-'))
  try {
    return await withColab(credentials, path.join(dir, 'sessions.json'), task)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

export async function saveAccount(
  base: string,
  label: string,
  file: string
): Promise<ColabAccount> {
  if (!label.trim() || label.trim().length > 80 || !path.isAbsolute(file)) {
    throw new Error('Enter an account label and an absolute user ADC file path on this host.')
  }
  const credentials = await realpath(file)
  const info = await stat(credentials)
  if (!info.isFile() || info.size > 65536) {
    throw new Error('Select a Google user ADC file.')
  }
  return withColabAccount(base, credentials, async (_, email) => {
    const id = createHash('sha256').update(email.toLowerCase()).digest('hex')
    const account = { id, label: label.trim(), email }
    await mkdir(path.join(base, 'accounts'), { recursive: true, mode: 0o700 })
    await atomicJson(accountFile(base, id), { ...account, credentials })
    return account
  })
}

export async function forgetAccount(base: string, id: string) {
  await rm(accountFile(base, id), { force: true })
}

export function parseUsage(text: string): ColabUsage {
  const number = (pattern: RegExp) => {
    const match = pattern.exec(text)
    if (!match || !Number.isFinite(Number(match[1]))) {
      throw new Error('Colab returned an unrecognized usage report.')
    }
    return Number(match[1])
  }
  return {
    balance: number(/^Current balance:\s*(-?\d+(?:\.\d+)?) compute units\s*$/m),
    unitsPerHour: number(/^Usage rate:\s*(\d+(?:\.\d+)?)\/hr\s*$/m),
    runtimes: number(/^Active assignments:\s*(\d+)\s*$/m),
    checkedAt: new Date().toISOString()
  }
}

export async function accountUsage(base: string, id: string): Promise<ColabUsage> {
  const account = await getAccount(base, id)
  return withColabAccount(base, account.credentials, async (cli, email) => {
    if (email.toLowerCase() !== account.email.toLowerCase()) {
      throw new Error('The credential file now belongs to another Google account.')
    }
    return parseUsage(await cli(['usage'], { capture: true }))
  })
}
