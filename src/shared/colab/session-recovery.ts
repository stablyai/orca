import { randomUUID } from 'node:crypto'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { errnoCodeOrUnknown } from '../errors/errno-code'

type Session = Record<string, unknown> & {
  name: string
  endpoint: string
  token: string
  url: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isTokenExpiry(value: unknown): boolean {
  if (typeof value !== 'string') {
    return false
  }
  const parts =
    /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|[+-](\d{2}):(\d{2}))$/.exec(value)
  if (!parts || !Number.isFinite(Date.parse(value))) {
    return false
  }
  const date = new Date(`${parts[1]}T00:00:00Z`)
  return (
    Number.isFinite(date.getTime()) &&
    date.getUTCFullYear() >= 1 &&
    date.toISOString().slice(0, 10) === parts[1] &&
    Number(parts[2]) < 24 &&
    Number(parts[3]) < 60 &&
    Number(parts[4]) < 60 &&
    Number(parts[5] ?? 0) < 24 &&
    Number(parts[6] ?? 0) < 60
  )
}

function isSession(entry: unknown): entry is Session {
  if (!isRecord(entry)) {
    return false
  }
  return (
    ['name', 'token', 'url'].every((key) => typeof entry[key] === 'string') &&
    typeof entry.endpoint === 'string' &&
    entry.endpoint.length > 0 &&
    ['variant', 'accelerator', 'machine_shape'].every(
      (key) => entry[key] === undefined || typeof entry[key] === 'string'
    ) &&
    ['kernel_id', 'session_id', 'running'].every(
      (key) => entry[key] == null || typeof entry[key] === 'string'
    ) &&
    (entry.token_expires_at == null || isTokenExpiry(entry.token_expires_at)) &&
    (entry.last_execution == null ||
      (Array.isArray(entry.last_execution) &&
        entry.last_execution.length === 3 &&
        typeof entry.last_execution[0] === 'string' &&
        (entry.last_execution[1] == null || typeof entry.last_execution[1] === 'string') &&
        typeof entry.last_execution[2] === 'string'))
  )
}

async function readSessionFile(file: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(file, 'utf8'))
  } catch (error) {
    if (error instanceof SyntaxError || errnoCodeOrUnknown(error) === 'ENOENT') {
      return undefined
    }
    throw error
  }
}

async function writeSessionFile(file: string, value: unknown) {
  const temporary = `${file}.${randomUUID()}`
  try {
    await writeFile(temporary, JSON.stringify(value), { mode: 0o600, flag: 'wx' })
    await rename(temporary, file)
  } finally {
    await rm(temporary, { force: true })
  }
}

function sessionEntry(mapping: unknown, session: string): Session | undefined {
  if (!isRecord(mapping)) {
    return undefined
  }
  // The provider rejects the entire mapping if any SessionState is invalid.
  if (!Object.values(mapping).every(isSession)) {
    return undefined
  }
  const entry = mapping[session]
  return isSession(entry) && entry.name === session ? entry : undefined
}

async function savedAssignment(config: string, session: string, email: string) {
  const saved = await readSessionFile(`${config}.assignment.json`)
  if (
    !isRecord(saved) ||
    saved.session !== session ||
    typeof saved.endpoint !== 'string' ||
    !saved.endpoint
  ) {
    return undefined
  }
  if (
    saved.email !== undefined &&
    (typeof saved.email !== 'string' || saved.email.toLowerCase() !== email.toLowerCase())
  ) {
    throw new Error('Restore the original Google account to manage this runtime.')
  }
  return { endpoint: saved.endpoint, email: saved.email, state: saved.state }
}

export async function saveColabAssignment(config: string, session: string, email: string) {
  const state = sessionEntry(await readSessionFile(config), session)
  if (!state) {
    throw new Error('Colab did not save the assigned runtime endpoint; workload not started.')
  }
  await writeSessionFile(`${config}.assignment.json`, {
    session,
    endpoint: state.endpoint,
    email,
    state
  })
}

export async function colabReleaseTarget(config: string, session: string, email: string) {
  const current = sessionEntry(await readSessionFile(config), session)
  const saved = await savedAssignment(config, session, email)
  if (current && (!saved || current.endpoint === saved.endpoint)) {
    return session
  }
  if (!saved) {
    throw new Error('The Colab session mapping and saved assignment endpoint are unavailable.')
  }
  return saved.endpoint
}

export async function withColabDownloadSession<T>(
  config: string,
  session: string,
  email: string,
  privateDir: string,
  execute: (config: string) => Promise<T>
): Promise<T> {
  const mapping = await readSessionFile(config)
  const saved = await savedAssignment(config, session, email)
  const current = isRecord(mapping) ? mapping[session] : undefined
  if (saved && isRecord(current) && current.endpoint && current.endpoint !== saved.endpoint) {
    throw new Error('The Colab session now points to a different runtime.')
  }
  let state = sessionEntry(mapping, session)
  if (!state) {
    if (
      !saved ||
      typeof saved.email !== 'string' ||
      !isSession(saved.state) ||
      saved.state.name !== session ||
      saved.state.endpoint !== saved.endpoint
    ) {
      throw new Error('The Colab session metadata needed to recover outputs is unavailable.')
    }
    state = { ...saved.state, token_expires_at: null }
  }
  const recoveryConfig = path.join(privateDir, `${randomUUID()}.sessions.json`)
  // Keep downloads isolated from provider rewrites and inspectors' token refreshes.
  await writeSessionFile(recoveryConfig, { [session]: state })
  try {
    return await execute(recoveryConfig)
  } finally {
    await rm(recoveryConfig, { force: true })
  }
}
