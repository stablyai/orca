# Longest top-level tasks on Electron's browser main thread (CrBrowserMain) in a rig window's Chromium trace.
# Chromium writes Perfetto protobuf; needs `pip install perfetto` (it fetches trace_processor_shell once).
# Usage: python3 -I main-thread-trace-tasks.py <window.trace.json> [min-ms]
import sys
from perfetto.trace_processor import TraceProcessor
path = sys.argv[1]; min_ms = float(sys.argv[2]) if len(sys.argv) > 2 else 16
tp = TraceProcessor(trace=path)
q = lambda s: list(tp.query(s))
main = q("select utid from thread where name = 'CrBrowserMain'")
utids = ','.join(str(r.utid) for r in main)
tot = q(f"select count(*) n, sum(dur) d, min(ts) t0, max(ts+dur) t1 from slice join thread_track tt on slice.track_id = tt.id where tt.utid in ({utids}) and depth = 0")[0]
print(f"main top-level slices {tot.n}, busy {tot.d/1e6:.0f} ms over {(tot.t1-tot.t0)/1e6:.0f} ms")
rows = q(f"""select s.id, s.ts, s.dur, s.name, s.arg_set_id from slice s join thread_track tt on s.track_id = tt.id
 where tt.utid in ({utids}) and s.depth = 0 and s.dur >= {int(min_ms*1e6)} order by s.dur desc limit 15""")
for r in rows:
    args = q(f"select key, display_value from args where arg_set_id = {r.arg_set_id or -1}")
    a = {x.key.split('.')[-1]: x.display_value for x in args}
    src = a.get('function_name') or a.get('src_func') or ''
    file = a.get('file_name') or a.get('src_file') or ''
    kids = q(f"select name, dur from slice where ts >= {r.ts} and ts + dur <= {r.ts + r.dur} and track_id = (select track_id from slice where id = {r.id}) and depth between 1 and 4 order by dur desc limit 5")
    print(f"{r.dur/1e6:7.1f}ms @{(r.ts-tot.t0)/1e9:6.2f}s {r.name} [{file}:{src}] | " + '; '.join(f"{k.name} {k.dur/1e6:.1f}" for k in kids))
# Busy by top-level slice name
for r in q(f"""select s.name, count(*) n, sum(s.dur) d from slice s join thread_track tt on s.track_id = tt.id
 where tt.utid in ({utids}) and s.depth = 0 group by s.name order by d desc limit 8"""):
    print(f"  {r.d/1e6:8.0f}ms x{r.n} {r.name}")
