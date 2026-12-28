// Targeted probes; prints one line per check so two builds can be diffed.
export async function probe(H: any) {
  const out: string[] = []; process.on('unhandledRejection', () => {}); process.on('uncaughtException', (e: any) => out.push('UNCAUGHT ' + e.message))
  const T = H.Terminal
  const mk = (o: any = {}) => new T({ allowProposedApi: true, logLevel: 'off', cols: 20, rows: 5, scrollback: 50, ...o })
  const w = (t: any, d: any) => new Promise<void>(r => t.write(d, r))
  const ws = (t: any, d: any) => t._core._writeBuffer.writeSync(d)
  const P = (n: string, f: () => any) => { let v: any; try { v = f() } catch (e: any) { v = 'THROW ' + e.message.slice(0, 90) } out.push(n + ' = ' + (typeof v === 'string' ? v : JSON.stringify(v))) }
  // options
  let t = mk({ fontSize: 13 })
  P('keys', () => Object.keys(t.options).sort().join()); P('forin', () => { const k = []; for (const x in t.options) k.push(x); return k.length })
  P('spread.fontSize', () => ({ ...t.options }).fontSize ?? 'undefined'); P('entries', () => Object.entries(t.options).length); P('json', () => JSON.stringify(t.options).length > 100)
  P('assign', () => Object.assign({}, t.options).scrollback ?? 'undefined'); P('in', () => 'fontSize' in t.options); P('own', () => Object.hasOwn(t.options, 'fontSize'))
  P('clone', () => new T(t.options).options.fontSize); P('structuredClone', () => { const c = structuredClone({ ...t.options, logger: null, linkHandler: null, documentOverride: null }); return c.fontSize ?? 'undefined' })
  P('core keys', () => Object.keys(t._core.options).length); P('raw keys', () => Object.keys(t._core.optionsService.rawOptions).length)
  P('set unknown direct', () => { (t.options as any).bogus = 1; return (t.options as any).bogus }); P('get unknown', () => String((t.options as any).nope))
  P('set obj unknown', () => { t.options = { fontSize: 20, bogus2: 1, tabStopWidth: 4 }; return [t.options.fontSize, t.options.tabStopWidth, t.options.bogus2] }); P('after unknown', () => [t.options.fontSize, t.options.tabStopWidth])
  P('set cols', () => { t.options.cols = 5 }); P('set obj cols', () => { t.options = { cols: 5 } })
  P('core set obj unknown', () => { t._core.options = { bogus3: 1, fontSize: 9 }; return t.options.fontSize })
  for (const [k, v] of [['fontSize', -1], ['fontSize', 'x'], ['scrollback', -5], ['cursorStyle', 'zz'], ['cursorStyle', undefined], ['fontWeight', 9999], ['fontWeight', 'bold'], ['tabStopWidth', 0], ['lineHeight', 0], ['minimumContrastRatio', 99], ['cursorWidth', 2.7], ['wordSeparator', undefined], ['windowsPty', null], ['windowsPty', undefined], ['scrollback', Infinity], ['theme', null], ['logLevel', 'nope']] as any)
    P(`opt ${k}=${v}`, () => { t.options[k] = v; return String(JSON.stringify(t.options[k])) })
  const ev: string[] = []; t._core.optionsService.onOptionChange((k: string) => ev.push(k)); t.options.fontSize = 31; t.options.fontSize = 31; t.options.convertEol = true; t.options = { fontSize: 32, scrollback: 7 }; P('events', () => ev.join())
  P('ctor bad', () => { const e = console.error; console.error = () => {}; try { return mk({ fontSize: -3, zzz: 1, scrollback: 9 }).options.scrollback } finally { console.error = e } })
  P('every option', () => { const x = mk(); return Object.keys(x._core.optionsService.rawOptions).map(k => k + ':' + JSON.stringify(x.options[k])).join() })
  // dispatch: every ident
  t = mk({ cols: 40, rows: 8 })
  const seen: string[] = []; t._core._inputHandler._parser.setCsiHandlerFallback((i: number, p: any) => seen.push('c' + i.toString(16))); t._core._inputHandler._parser.setEscHandlerFallback((i: number) => seen.push('e' + i.toString(16))); t._core._inputHandler._parser.setExecuteHandlerFallback((i: number) => seen.push('x' + i.toString(16))); t._core._inputHandler._parser.setOscHandlerFallback((i: number, a: string, d: any) => seen.push('o' + i + a + d))
  const inter = ['', ...Array.from({ length: 16 }, (_, i) => String.fromCharCode(0x20 + i))]
  for (const pre of ['', '?', '>', '=', '<']) for (const a of inter) for (let f = 0x40; f < 0x7f; f++) ws(t, `\x1b[${pre}1${a}${String.fromCharCode(f)}`)
  for (const a of inter) for (const b of ['', '(', ' ']) for (let f = 0x30; f < 0x7f; f++) { if (a === '' && 'PX]^_['.includes(String.fromCharCode(f))) continue; ws(t, `\x1b${a}${b}${String.fromCharCode(f)}`) }
  for (let c = 0; c < 0x20; c++) if (c !== 0x1b) ws(t, String.fromCharCode(c)); for (const c of [0x80, 0x81, 0x82, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89, 0x8d, 0x8e, 0x8f, 0x91, 0x99, 0x9a, 0x9c]) ws(t, String.fromCharCode(c))
  for (let i = 0; i < 200; i++) ws(t, `\x1b]${i};z\x07`)
  P('fallbacks', () => seen.length); const h: Record<string, number> = {}; for (const s of seen) h[s] = (h[s] ?? 0) + 1; P('fallback set', () => Object.keys(h).sort().join())
  // clear handlers
  t = mk(); const p = t._core._inputHandler._parser; const fb: string[] = []; p.setCsiHandlerFallback((i: number) => fb.push('c' + i)); p.setEscHandlerFallback((i: number) => fb.push('e' + i)); p.setOscHandlerFallback((i: number, a: string) => fb.push('o' + i + a)); p.setExecuteHandlerFallback((i: number) => fb.push('x' + i))
  p.clearCsiHandler({ final: 'A' }); p.clearEscHandler({ final: '7' }); p.clearEscHandler({ final: '\\' }); p.clearOscHandler(2); p.clearExecuteHandler('\x07'); p.clearExecuteHandler('\n')
  ws(t, 'ab\n\x07\x1b[A\x1b7\x1b\\\x1b]2;x\x07\x1b[3;3H'); P('cleared', () => fb.join() + '|' + t.buffer.active.cursorX + ',' + t.buffer.active.cursorY)
  p.registerCsiHandler({ final: 'A' }, () => false); p.setExecuteHandler('\n', () => fb.push('LF')); ws(t, '\x1b[A\n'); P('re-registered', () => fb.join())
  // oversized
  const LIM = 10000000
  for (const n of [LIM - 2, LIM, LIM + 1]) for (const parts of [1, 3]) { t = mk(); const ti: number[] = []; t.onTitleChange((s: string) => ti.push(s.length)); const d = 'q'.repeat(n); ws(t, '\x1b]2;'); for (let i = 0; i < parts; i++) ws(t, d.slice(Math.floor(n * i / parts), Math.floor(n * (i + 1) / parts))); ws(t, '\x07ok\x1b]2;fine\x07'); P(`osc ${n - LIM}/${parts}`, () => [ti, t.buffer.active.getLine(0).translateToString(true)]); t.dispose() }
  // every byte split
  const S = 'a\x1b[1;38;2;1;2;3mb\x1b]0;ti\u6f22tle\x1b\\\x1bP$qm\x1b\\\x1b]8;id=x;http://a\x07L\x1b]8;;\x07\x1b(0q\x1b(B\x9b4mz\x9d2;c1\x9c\x1b[?1049h\x1b[2J\x1b[?1049l\x1b]4;1;?;2;?\x07\x1b[c'
  const st = async (cut: number[], hs: boolean) => { const x = mk(); const e: string[] = []; x.onData((d: string) => e.push(d)); x.onTitleChange((d: string) => e.push('T' + d)); if (hs) { x.parser.registerOscHandler(0, (d: string) => { e.push('H' + d); return Promise.resolve(false) }); x.parser.registerCsiHandler({ final: 'm' }, () => Promise.resolve(false)); x.parser.registerEscHandler({ intermediates: '(', final: '0' }, () => Promise.resolve(false)) } let a = 0; for (const c of [...cut, S.length]) { x.write(S.slice(a, c)); a = c } await w(x, ''); const c = x._core.buffer.lines.get(0); let s = ''; for (let i = 0; i < 8; i++) s += c.getString(i) + c.getFg(i) + ',' + c.getBg(i) + ';'; x.dispose(); return e.join('/') + s }
  for (const hs of [false, true]) { const whole = await st([], hs); let bad = 0; for (let i = 1; i < S.length; i++) if (await st([i], hs) !== whole) bad++; P(`splits hs=${hs}`, () => [bad, whole]) }
  // in-flight dispose
  t = mk(); const c = t._core; const ev2: string[] = []; const dat = c._inputHandler; t.parser.registerCsiHandler({ final: 'z' }, () => { t.dispose(); return true }); try { ws(t, 'A\x1b[z\x1b[3;5HB\x1b[2J') } catch (e: any) { ev2.push(e.message) } P('dispose mid-parse', () => ev2.join() + JSON.stringify([0, 1, 2].map(i => c._bufferService.buffer.lines.get(i)?.translateToString(true))) + c._bufferService.buffer.x)
  // custom handler lifecycle
  t = mk(); const log: string[] = []; const d1 = t.parser.registerCsiHandler({ final: 'H' }, () => { log.push('1'); return false }); const d2 = t.parser.registerCsiHandler({ final: 'H' }, () => { log.push('2'); d1.dispose(); return false }); ws(t, '\x1b[2;2H'); log.push(t.buffer.active.cursorX + ''); d2.dispose(); ws(t, '\x1b[3;3H'); log.push(t.buffer.active.cursorX + ''); P('handlers', () => log.join())
  t = mk(); const l3: string[] = []; t.parser.registerCsiHandler({ final: 'H' }, () => { t.parser.registerCsiHandler({ final: 'C' }, () => { l3.push('late'); return true }); return false }); ws(t, '\x1b[2;2H\x1b[5C'); P('register in handler', () => l3.join() + t.buffer.active.cursorX)
  t = mk(); const l4: string[] = []; ws(t, '\x1b]2;ab'); t.parser.registerOscHandler(2, (d: string) => { l4.push('H' + d); return false }); t.onTitleChange((d: string) => l4.push('T' + d)); ws(t, 'cd\x07'); P('register mid-OSC', () => l4.join())
  t = mk(); const l5: string[] = []; const d5 = t.parser.registerOscHandler(2, (d: string) => { l5.push('H' + d); return true }); t.onTitleChange((d: string) => l5.push('T' + d)); ws(t, '\x1b]2;ab'); d5.dispose(); ws(t, 'cd\x07'); P('dispose mid-OSC', () => l5.join())
  for (const boom of ['osc', 'csi', 'esc']) { t = mk(); const reg = { osc: () => t.parser.registerOscHandler(2, () => { throw new Error('x') }), csi: () => t.parser.registerCsiHandler({ final: 'm' }, () => { throw new Error('x') }), esc: () => t.parser.registerEscHandler({ final: '7' }, () => { throw new Error('x') }) } as any; const d = reg[boom](); const l: string[] = []; t.onTitleChange((s: string) => l.push(s)); try { ws(t, 'a\x1b]2;q\x07\x1b[1m\x1b7b') } catch (e: any) { l.push('E') } d.dispose(); ws(t, '\x1b]2;after\x07c'); P('throw ' + boom, () => l.join() + t.buffer.active.getLine(0).translateToString(true)) }
  t = mk(); t.parser.registerOscHandler(2, () => Promise.reject(new Error('rej'))); const er = console.error; const l6: string[] = []; t.onTitleChange((s: string) => l6.push(s)); await w(t, '\x1b]2;q\x07z').catch(() => {}); P('reject', () => l6.join() + t.buffer.active.getLine(0).translateToString(true))
  console.log(out.join('\n')); process.exit(0)
}
declare const process: any
