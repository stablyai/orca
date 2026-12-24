// The cloud path of an open mic against a fake OpenAI-compatible endpoint on localhost. No key, no real provider.
// node --import tsx tests/tools/live-open-mic/run-open-mic-cloud.ts --clips <dir> [--delay-ms 300]
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { createSpeechHost, loadClips, runScenario, SAMPLE_RATE } from './open-mic-harness'

const arg = (name: string): string | undefined => {
  const index = process.argv.indexOf(`--${name}`)
  return index === -1 ? undefined : process.argv[index + 1]
}
const clipDir = arg('clips')
if (!clipDir) {
  console.error('usage: run-open-mic-cloud.ts --clips <dir> [--delay-ms 300]')
  process.exit(1)
}
const answerDelayMs = Number(arg('delay-ms') ?? 300)

async function main(): Promise<void> {
  const uploads: { at: number; wavBytes: number; seconds: number; auth: string | undefined }[] = []
  const startedAt = performance.now()
  const server = createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      const body = Buffer.concat(chunks)
      const riff = body.indexOf('RIFF')
      const wavBytes = riff === -1 ? 0 : body.readUInt32LE(riff + 4) + 8
      const seconds = Math.max(0, wavBytes - 44) / 2 / SAMPLE_RATE
      uploads.push({
        at: Math.round(performance.now() - startedAt),
        wavBytes,
        seconds,
        auth: request.headers.authorization
      })
      const text = `phrase ${uploads.length}, ${seconds.toFixed(2)} seconds`
      setTimeout(() => {
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ text }))
      }, answerDelayMs)
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (address === null || typeof address === 'string') {
    throw new Error('The fake endpoint did not get a port.')
  }
  const { port } = address
  const { stt } = createSpeechHost(tmpdir(), async () => ({
    url: `http://127.0.0.1:${port}/v1/audio/transcriptions`,
    model: 'fake-transcribe',
    apiKey: 'fake-key-for-localhost',
    label: 'fake endpoint'
  }))

  const clips = loadClips(clipDir!)
  const steps = ['en1', 'es1', 'mix1', 'en3'].map((clip) => ({ clip, gapAfterMs: 2500 }))
  const spokenSeconds = steps.reduce(
    (total, step) => total + clips.get(step.clip)!.samples.length / SAMPLE_RATE,
    0
  )
  const fedSeconds = spokenSeconds + steps.length * 2.5 + 0.5
  const owner = 'live-cloud-harness'
  const run = await runScenario({
    clips,
    steps,
    start: async (sink) => {
      await stt.startDictation('openai-compatible', sink, [], owner, undefined, { openMic: true })
      return {
        feed: (samples) => void stt.feedAudio(samples, SAMPLE_RATE, owner),
        stop: () => stt.stopDictation(owner)
      }
    }
  })
  server.close()
  const uploadedSeconds = uploads.reduce((total, upload) => total + upload.seconds, 0)
  console.log(
    JSON.stringify({
      answerDelayMs,
      uploads: uploads.length,
      turnsSent: run.sent.length,
      fedSeconds: Number(fedSeconds.toFixed(1)),
      spokenSeconds: Number(spokenSeconds.toFixed(1)),
      uploadedSeconds: Number(uploadedSeconds.toFixed(1)),
      partials: run.events.filter((event) => event.kind === 'partial').length,
      authorizationSent: uploads.every((upload) => upload.auth === 'Bearer fake-key-for-localhost')
    })
  )
  for (const timing of run.timings) {
    console.log(
      `  ${timing.clip.padEnd(6)} first text ${timing.firstTextMs} ms  final ${timing.finalMs} ms  sent ${timing.sentMs} ms  "${timing.heard}"`
    )
  }
}

void main().then(() => process.exit(0))
