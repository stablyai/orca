import type { InlineMath } from 'mdast-util-math'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { visit } from 'unist-util-visit'
import { describe, expect, it } from 'vitest'
import { chatMarkdownRemarkPlugins } from './chat-markdown-pipeline'

function inlineMath(source: string): string[] {
  const processor = unified().use(remarkParse).use(chatMarkdownRemarkPlugins)
  const found: string[] = []
  visit(processor.runSync(processor.parse(source)), 'inlineMath', (node: InlineMath) => {
    found.push(node.value)
  })
  return found
}

describe('chat inline math dollar delimiters', () => {
  it.each([
    [
      String.raw`Verdict: Clean future process-intensification work (max KKT $4.3 \times 10^{-8}$, Li residual $1.5 \times 10^{-14}$ mol/L, heat $2.3 \times 10^{-9}$ MJ/h) — genuine ~$180/t upside`,
      [
        String.raw`4.3 \times 10^{-8}`,
        String.raw`1.5 \times 10^{-14}`,
        String.raw`2.3 \times 10^{-9}`
      ]
    ],
    [String.raw`$5 \text{a {b {c}} mol}$`, [String.raw`5 \text{a {b {c}} mol}`]],
    ['$5 mol x^2$', []],
    ['$5 for x_1 and ($y$)', ['y']],
    // A number-led body is a price when a bare word follows it or it is no finished expression.
    ['$2 + 2 = 4$', ['2 + 2 = 4']],
    ['$5!$', ['5!']],
    ['It costs $5 ($x$ units).', ['x']],
    // A closer after `./(` before a name is a route parameter, not the end of math.
    [
      'Updated [users.$userId.tsx:42](file:///app/routes/users.$userId.tsx#L42) and routes/$slug.tsx with $x/y$.',
      ['x/y']
    ],
    ['[($locale).products.$handle.tsx](file:///app/routes/($locale).products.$handle.tsx)', []],
    // A `$` after a separator starts the next shell variable; math before a name ends on a term.
    [
      [
        'export PATH="$HOME/.local/bin:$PATH"',
        'cp "$SRC" "$DST"',
        'exec "$BIN" "$@"',
        'curl http://$HOST:$PORT/health',
        'ssh $USER@$HOST',
        'tar xf $NAME-$VERSION.tar.gz',
        '${REGISTRY}/${IMAGE}',
        '${IMAGE}:v${TAG}',
        '${{ github.ref_name }}-${{ github.sha }}'
      ].join('\n\n'),
      []
    ],
    ['the $n$th root of $z$kg', ['n', 'z']],
    [
      String.raw`$x-$coordinate, $\ell_1-$norm, $f'$s, $Na^+$ions, $5\,$kg, a$<$b, $\{$c`,
      ['x-', String.raw`\ell_1-`, "f'", 'Na^+', String.raw`5\,`, '<', String.raw`\{`]
    ],
    [
      'Ví dụ: đơn 100$, khách trả toàn bộ bằng thẻ, không dùng credit. Admin tạo credit memo hoàn 100$.',
      []
    ],
    ['2$(x)$', ['(x)']],
    [String.raw`3$\pi$, 4$\pi$`, [String.raw`\pi`, String.raw`\pi`]]
  ])('%s', (source, expected) => {
    expect(inlineMath(source)).toEqual(expected)
  })
})
