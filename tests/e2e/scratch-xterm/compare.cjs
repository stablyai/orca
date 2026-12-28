// compare.cjs <root> <a> <b> : every step, cells and pixels
const fs = require('fs'), path = require('path')
const { PNG } = require(require.resolve('playwright-core/lib/utilsBundle', { paths: [process.cwd(), path.dirname(require.resolve('@playwright/test', { paths: [process.cwd()] }))] }))
const [root, a, b] = process.argv.slice(2)
let cells = 0, pix = 0, n = 0, missing = 0
for (const g of ['gpu-off', 'gpu-on']) {
  const A = path.join(root, a, g), B = path.join(root, b, g)
  const names = [...new Set([...(fs.existsSync(A) ? fs.readdirSync(A) : []), ...(fs.existsSync(B) ? fs.readdirSync(B) : [])])].filter((f) => f.endsWith('.png')).sort()
  if (!names.length) missing++
  for (const f of names) {
    const c = f.replace('.png', '.cells')
    if (![A, B].every((d) => fs.existsSync(path.join(d, f)))) { missing++; console.log(g, f, 'MISSING on one side'); continue }
    n++
    const ca = fs.readFileSync(path.join(A, c), 'utf8').split('\n'), cb = fs.readFileSync(path.join(B, c), 'utf8').split('\n')
    let rows = 0, first = ''
    for (let i = 0; i < Math.max(ca.length, cb.length); i++) if (ca[i] !== cb[i]) { rows++; first ||= `row ${i}\n   A ${JSON.stringify(ca[i])?.slice(0, 300)}\n   B ${JSON.stringify(cb[i])?.slice(0, 300)}` }
    const pa = PNG.sync.read(fs.readFileSync(path.join(A, f))), pb = PNG.sync.read(fs.readFileSync(path.join(B, f)))
    let d = 0, max = 0, x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1
    if (pa.width !== pb.width || pa.height !== pb.height) d = -1
    else for (let i = 0; i < pa.data.length; i += 4) { const m = Math.max(...[0, 1, 2].map((k) => Math.abs(pa.data[i + k] - pb.data[i + k]))); if (m) { d++; max = Math.max(max, m); const x = (i / 4) % pa.width, y = (i / 4 / pa.width) | 0; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y) } }
    if (rows) { cells++; console.log(g, c, `${rows} rows differ, first ${first}`) }
    if (d) { pix++; console.log(g, f, d < 0 ? `size ${pa.width}x${pa.height} vs ${pb.width}x${pb.height}` : `${d} px differ, max ${max}, box ${x0},${y0}-${x1},${y1}`) }
  }
}
console.log(`RESULT ${a} vs ${b}: ${n} steps, ${cells} with cell differences, ${pix} with pixel differences, ${missing} missing`)
