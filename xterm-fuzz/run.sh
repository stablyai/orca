#!/usr/bin/env bash
# run.sh <base checkout> <other checkout> <from> <to> <work dir>
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); base=$1; other=$2; from=$3; to=$4; w=$5
mkdir -p "$w"; cp "$here"/core.ts.txt "$w/core.ts"; cp "$here"/probe.ts.txt "$w/probe.ts"; bun=$base/node_modules/.bin/bun
for side in base other; do d=${!side}; mkdir -p "$w/typed-$side"; cp "$w/core.ts" "$base/src/packages/xterm/headless/source/tsconfig.json" "$w/typed-$side/"
  for k in web node bun; do sed "s#@SIDE@#$d#g" "$here/$k.tmpl" > "$w/$k-$side.ts"; done; sed "s#@SIDE@#$d#g" "$here/bunt.tmpl" > "$w/typed-$side/entry.ts"
  (cd "$d" && "$bun" build --compile --aot --conditions=orca-source "$w/bun-$side.ts" --outfile "$w/bun-$side" && "$bun" build --compile --aot --conditions=orca-source "$w/typed-$side/entry.ts" --outfile "$w/bunt-$side"); done
cd "$w"; fail=0
for ((f = from; f < to; f += 500)); do t=$((f + 500 < to ? f + 500 : to))
  for k in web slow fast bun bunt; do for side in base other; do case $k in web) c="node web-$side.ts" ;; slow) c="env FAST=0 node node-$side.ts" ;; fast) c="env FAST=1 node node-$side.ts" ;; *) c="./$k-$side" ;; esac; $c $f $t > $k-$side.out & done; wait
    n=$(wc -l < $k-other.out); d=$(diff $k-base.out $k-other.out | grep -c '^>' || true); echo "RESULT $k seeds $f-$t ran $n/$(wc -l < $k-base.out) throws $(grep -c THROW $k-base.out || true) diffs $d $(diff $k-base.out $k-other.out | grep '^>' | cut -d' ' -f2 | head -5 | xargs)"
    [[ $n == $((t - f)) && $d == 0 ]] || fail=1; done; done
exit $fail
