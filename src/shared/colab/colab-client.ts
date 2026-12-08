import { spawnProcess } from '@orca/process-host'
import { mkdtemp, open, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { errnoCodeOrUnknown } from '../errors/errno-code'

export type Colab = (
  args: string[],
  options?: {
    capture?: boolean
    input?: string
    signal?: AbortSignal
    onOutput?: (text: string) => void
  }
) => Promise<string>

async function readSessionFile(file: string) {
  try {
    return JSON.parse(await readFile(file, 'utf8'))
  } catch (error) {
    if (error instanceof SyntaxError || errnoCodeOrUnknown(error) === 'ENOENT') {
      return undefined
    }
    throw error
  }
}

async function sessionEndpoint(config: string, session: string): Promise<string | undefined> {
  const entry = (await readSessionFile(config))?.[session]
  if (
    entry?.name === session &&
    typeof entry.token === 'string' &&
    typeof entry.url === 'string' &&
    typeof entry.endpoint === 'string' &&
    entry.endpoint.length
  ) {
    return entry.endpoint
  }
  return undefined
}

export async function withColab<T>(
  credentials: string,
  config: string,
  execute: (cli: Colab, email: string) => Promise<T>
): Promise<T> {
  const handle = await open(credentials, 'r')
  let raw: string
  try {
    const info = await handle.stat()
    if (!info.isFile() || info.size > 65536) {
      throw new Error('Select a Google user ADC file.')
    }
    const buffer = Buffer.alloc(info.size)
    let offset = 0
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, null)
      if (!bytesRead) {
        break
      }
      offset += bytesRead
    }
    raw = buffer.toString('utf8', 0, offset)
  } finally {
    await handle.close()
  }
  let adc
  try {
    adc = JSON.parse(raw)
  } catch {
    throw new Error('The selected file is not valid Google user ADC JSON.')
  }
  if (
    adc?.type !== 'authorized_user' ||
    ![adc.client_id, adc.client_secret, adc.refresh_token].every(
      (s) => typeof s === 'string' && s.length
    )
  ) {
    throw new Error('Select a Google user Application Default Credentials file.')
  }
  // The selected file can change during a run. Give every child the same private user credential.
  const privateDir = await mkdtemp(path.join(path.dirname(config), 'auth-'))
  const snapshot = path.join(privateDir, 'adc.json')
  try {
    await writeFile(
      snapshot,
      JSON.stringify({
        type: 'authorized_user',
        client_id: adc.client_id,
        client_secret: adc.client_secret,
        refresh_token: adc.refresh_token
      }),
      { mode: 0o600, flag: 'wx' }
    )
    const invoke: Colab = (args, { capture = false, input, onOutput, signal } = {}) =>
      new Promise((resolve, reject) => {
        signal?.throwIfAborted()
        const child = spawnProcess({
          program: 'colab',
          args: ['--auth', 'adc', '--config', config, ...args],
          env: { ...process.env, GOOGLE_APPLICATION_CREDENTIALS: snapshot, PYTHONUNBUFFERED: '1' },
          stdio: [
            input === undefined ? 'ignore' : 'pipe',
            capture || onOutput ? 'pipe' : 'inherit',
            onOutput ? 'pipe' : 'inherit'
          ]
        })
        const abort = () => {
          child.kill('SIGKILL')
        }
        signal?.addEventListener('abort', abort, { once: true })
        let output = ''
        child.stdout?.setEncoding('utf8').on('data', (s: string) => {
          if (capture) {
            if (output.length + s.length > 65536) {
              child.kill()
              reject(new Error('Unexpectedly large Colab response.'))
              return
            }
            output += s
          } else {
            process.stdout.write(s)
            onOutput?.(s)
          }
        })
        child.stderr?.setEncoding('utf8').on('data', (s: string) => {
          process.stderr.write(s)
          onOutput?.(s)
        })
        child.on('error', reject)
        child.on('close', (code, exitSignal) => {
          signal?.removeEventListener('abort', abort)
          if (signal?.aborted) {
            reject(signal.reason)
          } else if (code === 0) {
            resolve(output)
          } else {
            reject(new Error(`colab ${args[0]} failed (${exitSignal ?? code}).`))
          }
        })
        child.stdin?.on('error', reject)
        child.stdin?.end(input)
      })
    const cli: Colab = async (args, options) => {
      const sessionIndex = args.findIndex((arg) => arg === '-s' || arg === '--session') + 1
      const session = sessionIndex ? args[sessionIndex] : undefined
      const assignmentFile = `${config}.assignment.json`
      if (args[0] === 'stop' && session) {
        const current = await sessionEndpoint(config, session)
        const saved = await readSessionFile(assignmentFile)
        const endpoint =
          saved?.session === session && typeof saved.endpoint === 'string' && saved.endpoint.length
            ? saved.endpoint
            : undefined
        if (!current || (endpoint && current !== endpoint)) {
          if (!endpoint) {
            throw new Error(
              'The Colab session mapping and saved assignment endpoint are unavailable.'
            )
          }
          args = [...args]
          args[sessionIndex] = endpoint
        }
      }
      const result = await invoke(args, options)
      if (args[0] === 'new' && session) {
        const endpoint = await sessionEndpoint(config, session)
        if (!endpoint) {
          throw new Error('Colab did not save the assigned runtime endpoint; workload not started.')
        }
        // The provider rewrites sessions.json in place; persist its release handle before abortable work.
        await writeFile(assignmentFile, JSON.stringify({ session, endpoint }), {
          mode: 0o600,
          flag: 'wx'
        })
      }
      return result
    }
    const identity = await cli(['whoami'], { capture: true })
    const email = /^Email:\s*([^\s<>]+@[^\s<>]+)[ \t]*\r?$/m.exec(identity)?.[1]
    if (!email) {
      throw new Error('Colab could not verify the signed-in email.')
    }
    return await execute(cli, email)
  } finally {
    await rm(privateDir, { recursive: true, force: true })
  }
}
