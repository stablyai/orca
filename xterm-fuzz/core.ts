// Differential fuzz core. Runs one build; the runner compares digests between two builds.
type T = any
export type Env = { Terminal: any; Serialize: any; Unicode11: any; fast?: boolean; plant?: string }
const u32 = (n: number) => n >>> 0
export function rng(seed: number) {
  let s = (Math.imul(seed, 0x9e3779b1) ^ 0x5bd1e995) | 0
  return (limit: number): number => {
    s = (s + 0x6d2b79f5) | 0
    let t = Math.imul(s ^ (s >>> 15), 1 | s)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) % limit
  }
}
type R = (n: number) => number
class Hash {
  a = 0x811c9dc5 | 0; b = 0x1b873593 | 0
  add(s: string) {
    let a = this.a, b = this.b
    for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = Math.imul(a ^ c, 0x01000193); b = Math.imul(b ^ c, 0x5bd1e995) ^ (b >>> 13) }
    this.a = Math.imul(a ^ 0x7c, 0x01000193); this.b = Math.imul(b ^ 0x7c, 0x5bd1e995)
  }
  get() { return u32(this.a).toString(16).padStart(8, '0') + u32(this.b).toString(16).padStart(8, '0') }
}
const pick = <X>(r: R, xs: readonly X[]): X => xs[r(xs.length)]
const CSI_F = '@ABCDEFGHIJKLMPSTXZ^`abcdefghlmnqrstu}~p'
const SGR = [0, 1, 2, 3, 4, 5, 7, 8, 9, 21, 22, 23, 24, 25, 27, 28, 29, 30, 31, 37, 39, 40, 41, 47, 49, 53, 55, 59, 90, 97, 100, 107]
const COL = [0, 1, 127, 128, 255]
const rgb = (r: R) => `${pick(r, COL)};${r(256)};${pick(r, COL)}`
const WORDS = ['hello world', 'src/main/task.ts', 'PASS', 'error: x', 'zażółć', '漢字テスト', '한국어', '😀🎉', '👩\u200d💻', 'e\u0301a\u0308', '─│┌┐', 'ﬁ\u00ad', '\u200b', '\u0301', '\ufeff', '\ud83d', '\udc00', 'ａｂ', '🇺🇸', '❤\ufe0f', '\u{10ffff}', '\uffff', '\u0a00\u0a01']
const PIECES: ((r: R) => string)[] = [
  r => pick(r, WORDS), r => pick(r, WORDS) + ' ', r => pick(r, WORDS).repeat(1 + r(6)),
  r => String.fromCharCode(0x20 + r(95)).repeat(1 + r(90)), r => ' '.repeat(r(40)), r => String.fromCharCode(0x20 + r(95)),
  () => '\r\n', () => '\r\n', () => '\n', () => '\r', () => '\b', () => '\t', () => '\x07', () => '\x0e', () => '\x0f', () => '\x0b', () => '\x0c',
  r => `\x1b[${pick(r, SGR)}m`, r => `\x1b[${pick(r, SGR)};${pick(r, SGR)}m`, r => `\x1b[${pick(r, SGR)};${pick(r, SGR)};${pick(r, SGR)}m`,
  () => '\x1b[m', () => '\x1b[9m', () => '\x1b[9;7;1m',
  r => `\x1b[38;2;${rgb(r)}m`, r => `\x1b[48;2;${rgb(r)}m`, r => `\x1b[9;38;2;255;255;255;48;2;255;255;255m`, r => `\x1b[38:2::${r(256)}:${r(256)}:${r(256)}m`,
  r => `\x1b[38;5;${r(256)}m`, r => `\x1b[48;5;${r(256)}m`, r => `\x1b[4:${r(7)}m`, r => `\x1b[58:2::${r(256)}:${r(256)}:${r(256)}m`, r => `\x1b[58;5;${r(256)}m`, () => '\x1b[59m',
  r => `\x1b[${1 + r(30)};${1 + r(90)}H`, r => `\x1b[${r(5)}J`, r => `\x1b[?${r(4)}J`, r => `\x1b[${r(4)}K`, r => `\x1b[?${r(4)}K`,
  r => `\x1b[${r(12)}${CSI_F[r(CSI_F.length)]}`, r => `\x1b[${CSI_F[r(CSI_F.length)]}`, r => `\x1b[${r(12)};${r(12)}${CSI_F[r(CSI_F.length)]}`,
  r => `\x1b[${pick(r, ['?', '>', '=', '<', '!'])}${r(9)}${CSI_F[r(CSI_F.length)]}`, r => `\x1b[${r(5)}${pick(r, [' ', '!', '"', "'", '$', '*', ' !', '#'])}${pick(r, ['@', 'A', 'p', 'q', '}', '~', 'x'])}`,
  r => `\x1b[?${r(9)}$p`, r => `\x1b[${pick(r, [4, 20])}$p`, r => `\x1b[${r(3)}"q`, r => `\x1b[${r(8)} q`,
  r => `\x1b[?${pick(r, [1, 3, 6, 7, 9, 12, 25, 45, 47, 66, 1000, 1002, 1003, 1004, 1006, 1016, 1047, 1048, 1049, 2004, 2026, 9001])}${pick(r, ['h', 'l'])}`,
  r => `\x1b[?1049${pick(r, ['h', 'l'])}`, r => `\x1b[${pick(r, [4, 20])}${pick(r, ['h', 'l'])}`,
  r => `\x1b[${1 + r(8)};${1 + r(20)}r`, () => '\x1b[r', () => '\x1b[!p',
  r => `\x1b${'78DEHM=>cno|}~\\ZN'[r(17)]}`, () => '\x1b7', () => '\x1b8', () => '\x1bM', () => '\x1bH', () => '\x1b[g', () => '\x1b[3g', () => '\x1b#8',
  r => `\x1b${pick(r, ['(', ')', '*', '+', '-', '.', '/', ','])}${'0AB4C5RQKYE6ZH7=x'[r(17)]}`, () => '\x1b(0lqqk', () => '\x1b(B', () => '\x1b%G', () => '\x1b%@',
  r => pick(r, ['\x84', '\x85', '\x88', '\x8d', '\x9b1m', '\x9d0;t\x9c', '\x90$qm\x9c', '\x98x\x9c', '\x9fGa\x9c', '\x9c', '\x80', '\x99']),
  r => `\x1b]${pick(r, [0, 1, 2])};${pick(r, WORDS)}${pick(r, ['\x07', '\x1b\\', '\x9c'])}`,
  r => `\x1b]8;${pick(r, ['', 'id=a', 'id=b'])};${pick(r, ['http://a.b/c', 'file:///x;y', 'https://例え'])}\x07${pick(r, WORDS)}${r(3) ? '\x1b]8;;\x07' : ''}`,
  () => '\x1b]8;;\x1b\\', r => `\x1b]4;${r(256)};${pick(r, ['?', '#ff0011', 'rgb:1/2/3', 'zz'])}\x07`, r => `\x1b]${pick(r, [10, 11, 12])};${pick(r, ['?', '#123456', '?;?', 'x'])}\x07`,
  r => `\x1b]${pick(r, [104, 110, 111, 112])}${pick(r, ['', ';', ';1', ';1;2'])}\x07`, r => `\x1b]${pick(r, [3, 5, 7, 9, 52, 133, 777, 9999])};${pick(r, WORDS)}\x07`,
  r => `\x1b]${pick(r, ['', ';', 'x;', '1x;y', '0'])}\x07`, () => '\x1b]0;unterminated\x18', () => '\x1b]2;cancel\x1a', () => '\x1b]0;half\x1b[1mX',
  r => `\x1bP$q${pick(r, ['m', 'r', '"p', '"q', ' q', 'z'])}\x1b\\`, () => '\x1bP1;2+qabc\x1b\\', () => '\x1bPabort\x18', () => '\x1b_Gx=1;abc\x1b\\', () => '\x1b^pm\x1b\\', () => '\x1bXsos\x1b\\',
  () => '\x1b[38;5m', () => '\x1b[1;2;3;4;5;6;7;8;9;10;11;12;13;14;15;16;17;18;19;20;21;22;23;24;25;26;27;28;29;30;31;32;33;34m', () => '\x1b[99999999999;1H', () => '\x1b[1:2:3:4;5:6m', () => '\x1b[1\x18m', () => '\x1b[1\nA', () => '\x1b\x1b[1m', () => '\x1b[\x7f1m', () => '\x1b',
  r => `\x1b[${1 + r(30)}b`, r => `漢\x1b[${1 + r(3)}b`, r => Array.from({ length: 40 }, () => `\x1b[38;2;${r(256)};${r(256)};${r(256)}m#`).join(''),
  r => Array.from({ length: 6 }, (_, i) => `\x1b[3${1 + i % 6}m${i % 3 ? 'PASS' : 'WARN'}\x1b[0m task-${i}.ts \x1b[36m${i * 7}\x1b[0m ms\r\n`).join(''),
  r => `${'x'.repeat(r(120))}\r\n`, r => 'a\r\n'.repeat(1 + r(12)), r => `\x1b[4${r(8)}m\x1b[2K\r\n`, r => `\x1b[?2026h\x1b[H\x1b[48;5;${r(256)}m${'ab '.repeat(r(40))}\x1b[0m\x1b[?2026l`
]
const EVENTS = ['onData', 'onBinary', 'onBell', 'onTitleChange', 'onLineFeed', 'onScroll', 'onResize', 'onCursorMove']

function snapshot(term: T, h: Hash, deep: boolean, dump?: string[]) {
  const put = (s: string) => { h.add(s); if (dump) dump.push(s) }
  const core = term._core
  const ih = core._inputHandler
  const cell = term.buffer.active.getNullCell()
  const buf = (b: any, name: string) => {
    put(`${name} ${b.x},${b.y},${b.ybase},${b.ydisp},${b.scrollTop},${b.scrollBottom},${b.savedX},${b.savedY},${b.lines.length},${b.lines.maxLength} tabs=${Object.keys(b.tabs).filter(k => b.tabs[k]).join()} sv=${u32(b.savedCurAttrData.fg)},${u32(b.savedCurAttrData.bg)} mk=${b.markers.map((m: any) => m.line).join()}`)
    for (let y = 0; y < b.lines.length; y++) {
      const l = b.lines.get(y)
      if (!l) { put(`${y} -`); continue }
      let s = `${name}${y} w=${l.isWrapped} n=${l.length} t=${l.getTrimmedLength()} nb=${l.getNoBgTrimmedLength()} `
      const n = l.length
      for (let x = 0; x < n; x++) {
        l.loadCell(x, cell)
        const e = cell.extended
        s += `${u32(cell.content)}.${cell.fg}.${cell.bg}.${cell.combinedData}.${u32(e.ext)}.${e.urlId}|`
        if (deep) s += `${l.getFg(x)}.${l.getBg(x)}.${l.getString(x)}.${l.getCodePoint(x)}.${l.getWidth(x)}.${l.hasWidth(x)}.${l.hasContent(x)}.${l.isCombined(x)}.${l.isProtected(x)}.${cell.isStrikethrough()}.${cell.getFgColor()}.${cell.isUnderline()}.${e.underlineStyle}.${e.underlineColor}|`
      }
      s += JSON.stringify(l.translateToString(true)) + JSON.stringify(l.translateToString(false)) + l.translateToString(true).length + JSON.stringify(l.translateToString())
      if (deep) {
        const o: number[] = []
        s += JSON.stringify(l.translateToString(false, 0, n, o)) + o.join() + JSON.stringify(l.translateToString(true, 1, Math.max(1, n - 1)))
        const c = l.clone(); s += c.isWrapped + JSON.stringify(c.translateToString(false)) + c.length
        for (let x = 0; x < n; x++) { c.loadCell(x, cell); s += `${u32(cell.content)}.${cell.fg}.${cell.bg}.${cell.combinedData}.${cell.extended.urlId}|` }
        // Editing a clone must never reach the original.
        const before = l.translateToString(false)
        if (n > 2) { const f = { content: 0x400058, fg: 0xff123456, bg: 0x3000001, combinedData: '', extended: cell.extended }; c.setCell(0, f); c.insertCells(1, 1, f); c.resize(n + 3, f); c.resize(2, f); c.fill(f) }
        s += (before === l.translateToString(false)) + '' + l.getFg(0)
      }
      put(s)
    }
  }
  buf(core.buffers.normal, 'N'); buf(core.buffers.alt, 'A')
  const a = ih._curAttrData, m = core.coreService
  put(`act=${core.buffers.active === core.buffers.alt} attr=${u32(a.fg)},${u32(a.bg)},${u32(a.extended.ext)},${a.extended.urlId} ps=${ih._parser.currentState},${ih._parser.precedingJoinState} title=${ih._windowTitle}|${ih._iconName} modes=${JSON.stringify(m.modes)}${JSON.stringify(m.decPrivateModes)}${m.isCursorHidden}${JSON.stringify(m.kittyKeyboard)} mouse=${core.mouseStateService?.activeProtocol},${core.mouseStateService?.activeEncoding} g=${core._charsetService.glevel}${JSON.stringify(core._charsetService.charset)} links=${JSON.stringify([...ih._oscLinkService._dataByLinkId.values()].map((l: any) => [l.id, l.data, l.lines.map((q: any) => q.line)]))}`)
}
function makeTerm(env: Env, opts: any, orcaUnicode: boolean) {
  const t: T = new env.Terminal({ allowProposedApi: true, logLevel: 'off', ...opts })
  if (orcaUnicode) { t.loadAddon(new env.Unicode11()); t.unicode.activeVersion = '11' }
  return t
}
const step = (t: T, d: any) => t._core._writeBuffer.writeSync(d)
const enc = new TextEncoder()
/** Operations straight on BufferLine objects: aliasing, stale text caches, sparse data. */
function lineCase(env: Env, r: R, note: (s: string) => void) {
  const term: T = new env.Terminal({ allowProposedApi: true, logLevel: 'off', cols: 10, rows: 2 })
  const L = term._core.buffer.lines.get(0).constructor
  const mk = () => term.buffer.active.getNullCell()
  const scratch = mk()
  const FG = [0, 0x80000000, 0xffffffff, 0x7fffffff, 0x3ffffff, 0x81123456, 5]
  const BG = [0, 0x3ffffff, 0x4000000, 0x20000000, 0x2000001]
  const ext = (c: any) => { c.extended = c.extended.clone(); c.extended.underlineStyle = r(6); c.extended.underlineColor = pick(r, [0x3ffffff, 0x1000005, -1]); c.extended.urlId = r(3); c.updateExtended() }
  const cell = (plain = false) => { const c = mk(); c.content = 0x400000 | (r(5) ? pick(r, [0x41, 0x7a, 0xe9, 0x2500, 0x20]) : 0); c.fg = pick(r, FG); c.bg = pick(r, BG)
    if (!plain && r(5) === 0) { c.content = 0x600000; c.combinedData = pick(r, ['e\u0301', 'a\u0308b', '\ud83d\udc69\u200d']) }
    if (!plain && r(5) === 0) ext(c)
    if (plain && r(3)) { c.content = 0x400000; c.fg = 0; c.bg = 0 }
    return c }
  const pool: any[] = [new L(20), new L(20, cell(true), true), new L(7), new L(300)]
  const steps = 60 + r(120)
  for (let i = 0; i < steps; i++) {
    const k = r(pool.length), l = pool[k], n = l.length, op = r(24)
    try {
      if (op < 4) l.setCell(r(n), cell())
      else if (op === 4) l.setCellFromCodepoint(r(n), pick(r, [0x41, 0x6f22, 0x1f600, 0]), 1, cell())
      else if (op === 5) l.addCodepointToCell(r(n), pick(r, [0x301, 0x200d, 0x1f600]), r(2))
      else if (op === 6) l.insertCells(r(n), 1 + r(n), cell(true))
      else if (op === 7) l.deleteCells(r(n), 1 + r(n), cell(true))
      else if (op === 8) { const a = r(n); l.replaceCells(a, a + r(n - a + 1), cell(true), r(2) === 0) }
      else if (op === 9) l.resize(1 + r(r(4) ? 40 : 300), cell(true))
      else if (op === 10) note('c' + l.cleanupMemory())
      else if (op === 11) l.fill(cell(r(2) === 0), r(3) === 0)
      else if (op === 12) l.copyFrom(pool[(k + 1 + r(pool.length - 1)) % pool.length])
      else if (op === 13) pool[r(pool.length)] = l.clone()
      else if (op === 14) { const s = pick(r, pool); const len = r(Math.min(n, s.length) + 1); l.copyCellsFrom(s, r(s.length - len + 1), r(n - len + 1), len, s === l ? r(2) === 0 : r(2) === 0) }
      else if (op < 18) l.compact()
      else if (op === 18) l._isWrapped = r(2) === 0
      else if (op === 19) l.set(r(n), [pick(r, FG), pick(r, ['a', 'e\u0301', '\u2500']), 1, 97])
      else if (op === 20) l.resetForScroll(new L(n, cell(true)), r(2) ? pool[(k + 1) % pool.length] : undefined)
      else if (op === 21) note(JSON.stringify(l.get(r(n + 2))))
      else if (op === 22) note(String(l.getSameStyleText?.(r(n), n)))
      else { const c = cell(); for (let x = 0; x < n; x++) l.setCell(x, r(9) ? c : cell(true)) }
    } catch { note('T' + op) }
    for (const q of pool) {
      let s = `${q.length},${q.isWrapped},${q.getTrimmedLength()},${q.getNoBgTrimmedLength()},${q.getStoredLength()}`
      s += JSON.stringify(q.translateToString(r(2) === 0)) + JSON.stringify(q.translateToString(true)) + JSON.stringify(q.translateToString(false))
      for (let x = 0; x < q.length; x++) { q.loadCell(x, scratch); s += `${u32(scratch.content)}.${scratch.fg}.${scratch.bg}.${scratch.combinedData}.${u32(scratch.extended?.ext)}.${scratch.extended?.urlId}.${q.getFg(x)}.${q.getBg(x)}|` }
      note(s)
    }
  }
  term.dispose()
}
export async function runCase(env: Env, seed: number, dump?: string[]): Promise<string> {
  const r = rng(seed)
  const h = new Hash()
  const note = (s: string) => { h.add(s); if (dump) dump.push(s) }
  if (seed % 7 === 3) { lineCase(env, r, note); return h.get() }
  const mode = seed % 4 // 0,1 sync; 2 custom handlers; 3 async handlers + every-byte splits
  const cols = seed % 97 === 0 ? 1030 + r(20) : seed % 23 === 0 ? 250 + r(20) : 2 + r(100)
  const opts = { cols, rows: 2 + r(20), scrollback: pick(r, [0, 5, 50, 300]), convertEol: r(6) === 0, reflowCursorLine: r(4) === 0, scrollOnEraseInDisplay: r(4) === 0, tabStopWidth: pick(r, [8, 8, 4, 1]), windowsPty: r(8) === 0 ? { backend: 'conpty', buildNumber: pick(r, [19000, 22000]) } : {}, vtExtensions: r(2) ? { kittyKeyboard: true } : {}, windowOptions: r(2) ? { getWinSizeChars: true, pushTitle: true, popTitle: true } : {} }
  const uni = r(3) > 0
  const term = makeTerm(env, opts, uni)
  const ser = new env.Serialize(); term.loadAddon(ser)
  for (const e of EVENTS) if (term[e]) term[e]((v: any) => note(`${e}:${JSON.stringify(v)}`))
  term._core._inputHandler.onRequestReset?.(() => note('reqreset'))
  term._core._inputHandler.onColor?.((v: any) => note('color' + JSON.stringify(v)))
  term._core._inputHandler.onRequestRefreshRows?.((v: any) => note('refresh' + JSON.stringify(v)))
  term.buffer.onBufferChange(() => note('bufchange'))
  const live: { dispose(): void }[] = []
  const ids: any[] = [{ final: 'm' }, { final: 'H' }, { final: 'K' }, { prefix: '?', final: 'h' }, { final: 'A' }, { final: 'J' }, { intermediates: '!', final: 'p' }, { prefix: '>', final: 'c' }, { final: 'x' }]
  const escs: any[] = [{ final: '7' }, { final: 'M' }, { final: 'c' }, { intermediates: '(', final: '0' }, { intermediates: '(', final: 'B' }, { final: '\\' }, { final: 'Z' }, { intermediates: '#', final: '8' }]
  const addHandler = () => {
    const k = r(5), ret = r(3) === 0, async_ = mode === 3 && r(2) === 0, self = r(5) === 0, tag = r(1e6)
    let d: any
    const fn = (p: any, q?: any) => {
      note(`H${k}.${tag}:${typeof p === 'string' ? p : p ? JSON.stringify(p.toArray ? p.toArray() : p) : ''}${q ? JSON.stringify(q.toArray ? q.toArray() : q) : ''}`)
      if (self) d.dispose()
      return async_ ? Promise.resolve(ret) : ret
    }
    const P = term.parser
    d = k === 0 ? P.registerCsiHandler(pick(r, ids), fn) : k === 1 ? P.registerEscHandler(pick(r, escs), fn) : k === 2 ? P.registerOscHandler(pick(r, [0, 1, 2, 4, 8, 10, 104, 112, 7, 133]), fn) : k === 3 ? P.registerDcsHandler(pick(r, [{ intermediates: '$', final: 'q' }, { intermediates: '+', final: 'q' }]), fn) : P.registerApcHandler({ final: 'G' }, fn)
    live.push(d)
  }
  if (mode >= 2) for (let i = 0; i < 1 + r(4); i++) addHandler()
  const steps = 12 + r(30)
  for (let i = 0; i < steps; i++) {
    let stream = ''
    for (let n = 1 + r(14); n > 0; n--) stream += PIECES[r(PIECES.length)](r)
    const every = r(8) === 0, bytes = r(3) === 0
    const src: any = bytes ? enc.encode(stream) : stream
    const on = r(3) > 0; if (env.fast !== undefined && seed % 5 === 0) env.Terminal.setFastPath(env.fast && on)
    for (let at = 0; at < src.length;) {
      const size = every ? 1 : 1 + r(r(3) === 0 ? 4 : 400)
      const part = bytes ? src.subarray(at, at + size) : src.slice(at, at + size)
      at += size
      if (mode === 3) { if (at >= src.length || r(40) === 0) await new Promise<void>(res => term.write(part, res)); else term.write(part) } else step(term, part)
    }
    const op = r(26)
    if (op < 8) term.resize(pick(r, [cols, 1 + r(130), 2 + r(12), 80]), 1 + r(30))
    else if (op === 8) term.clear()
    else if (op === 9) term.options.scrollback = pick(r, [0, 3, 40, 500])
    else if (op === 10) term.scrollLines(r(9) - 4)
    else if (op === 11) term.registerMarker(-r(3))
    else if (op === 12 && r(3) === 0) term.reset()
    else if (op === 13) term.options.convertEol = !term.options.convertEol
    else if (op === 14) { try { (term.options as any).tabStopWidth = r(4) } catch (e: any) { note('E' + e.message) } }
    else if (op === 15) for (let y = 0; y < term._core.buffer.lines.length; y++) term._core.buffer.lines.get(y)?.compact()
    else if (op === 16 && mode >= 2) addHandler()
    else if (op === 17 && live.length) live.splice(r(live.length), 1)[0].dispose()
    else if (op === 19) { // one palette, one width, moving boundaries: collides in the shared style caches
      let block = '\x1b[0m'
      for (let q = 0; q < 120; q++) { const w = Math.min(term.cols, 60); let at = 0; block += '\r\n'; for (let c = 0; at < w; c++) { const len = Math.min(w - at, 1 + r(24)); block += `\x1b[${31 + c % 2};${41 + (c >> 1) % 2}m` + 'y'.repeat(len); at += len } block += '\x1b[0m' }
      step(term, block)
    }
    else if (op === 18) { step(term, '\x1b[0m'); for (let q = 0; q < 60; q++) step(term, `\x1b[${31 + q % 6}mlog\x1b[0m row ${q}\r\n`) }
    if (i % 4 === 3 || i === steps - 1) snapshot(term, h, i === steps - 1, dump); else if (dump) snapshot(term, new Hash(), false, dump)
    if (i % 6 === 5 || i === steps - 1) {
      for (const so of [{}, { scrollback: 5 }, { excludeAltBuffer: true, excludeModes: true }]) note('S' + ser.serialize(so))
      if (i === steps - 1) note(ser.serializeAsHTML?.() ?? '')
      const back = makeTerm(env, { ...opts, cols: term.cols, rows: term.rows }, uni)
      step(back, ser.serialize()); snapshot(back, h, false, dump); back.dispose()
    }
  }
  note(`o=${JSON.stringify(['scrollback', 'tabStopWidth', 'convertEol', 'cols', 'rows', 'fontSize', 'theme'].map(k => term.options[k]))}`)
  term.dispose()
  if (env.fast !== undefined) env.Terminal.setFastPath(env.fast)
  return h.get()
}
export async function main(env: Env, argv: string[]) { await run(env, argv); if (process.stdout.writableLength) await new Promise<void>(r => process.stdout.write('', () => r())); process.exit(0) }
async function run(env: Env, argv: string[]) {
  const [from, to, only] = argv
  if (only === 'dump') { const d: string[] = []; await runCase(env, +from, d).catch(e => d.push('THROW ' + e.message)); console.log(d.join('\n')); return }
  for (let s = +from; s < +to; s++) {
    let v: string
    try { v = await runCase(env, s) } catch (e: any) { v = 'THROW ' + String(e?.message).slice(0, 120) }
    console.log(s + ' ' + v)
  }
}
declare const process: any
