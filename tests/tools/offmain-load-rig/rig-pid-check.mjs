// Lists PIDs from <work-root>/pids.ndjson that are still alive, so a run can prove it left nothing behind.
import fs from 'node:fs'
import path from 'node:path'

const file = path.join(process.argv[2], 'pids.ndjson')
const pids = new Set()
for (const line of fs.existsSync(file)
  ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean)
  : []) {
  const entry = JSON.parse(line)
  for (const pid of [entry.pid, ...(entry.pids ?? [])]) {
    if (Number.isInteger(pid) && pid > 0) {
      pids.add(pid)
    }
  }
}
const alive = [...pids].filter((pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
})
console.log(`PIDCHECK recorded=${pids.size} alive=${JSON.stringify(alive)}`)
