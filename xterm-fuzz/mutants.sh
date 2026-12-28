#!/usr/bin/env bash
# Plants one bug in the shipped web and Node bundles of <checkout> and requires a mismatch.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); other=$1; w=$2; p=$other/src/packages/xterm; mkdir -p "$w"; cp "$here/core.ts" "$w"
for k in web node; do f=$([ $k = web ] && echo "$p/lib/xterm.js" || echo "$p/headless/lib-headless/xterm-headless.js"); sed "s#@SIDE@#$other#g" "$here/$k.tmpl" > "$w/$k.ts"; (cd "$w" && node $k.ts 1 300 > $k.good); cp "$f" "$w/keep"
  for m in 's/\.fg=this\._compactFg>>>0/.fg=this._compactFg/' 's/_compactFg=\([a-z]*\)\._compactFg/_compactFg=0/'; do sed "$m" "$w/keep" > "$f"; if cmp -s "$w/keep" "$f"; then echo "MUTANT $k $m not applicable"; continue; fi
    (cd "$w" && node $k.ts 1 300 > $k.bad 2>/dev/null) || true; c=$(diff "$w/$k.good" "$w/$k.bad" | grep -c '^<' || true); echo "MUTANT $k $m caught $c/299"; done; cp "$w/keep" "$f"; done
