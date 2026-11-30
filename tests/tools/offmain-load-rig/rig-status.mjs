// One line per finished window in <work-root>/results.ndjson, for watching a run from another terminal.
import fs from 'node:fs'
import path from 'node:path'

const file = path.join(process.argv[2], 'results.ndjson')
const lines = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean) : []
for (const line of lines.slice(-Number(process.argv[3] ?? 12))) {
  const d = JSON.parse(line)
  const echo = d.echo ? `${d.echo.p50}/${d.echo.p99}/${d.echo.max}` : '-'
  console.log(
    `${d.profile} r${d.round} ${d.window} thr=${d.mainThreadCpuPct ?? '-'} proc=${d.mainProcessCpuPct ?? '-'} echo=${echo} loopMax=${Math.round(d.mainLoop?.maxMs ?? 0)}`
  )
}
console.log(`STATUS_END ${lines.length}`)
