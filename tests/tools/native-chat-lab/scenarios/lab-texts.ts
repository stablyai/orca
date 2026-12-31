export const SHORT_REPLY =
  'Done. The total now rounds to two decimals, and the existing test still passes.'

export const MEDIUM_REPLY = `The bug is in \`orderTotal\`. It multiplies floats and returns the raw result, so \`0.1 * 3\` prints as \`0.30000000000000004\`.

I'd fix it in one place:

1. Round once, at the end, in \`src/orders/total.ts\`.
2. Leave \`applyDiscount\` alone, because it takes the rounded total.

Want me to make the change?`

export const LONG_REPLY = Array.from(
  { length: 6 },
  (_, index) => `### Part ${index + 1}

The handler reads the pending rows, groups them by owner and writes one batch, so a burst of updates costs a single flush instead of one per row. It keeps the last committed fence and drops stale replies.

- Rows without an owner go to the shared batch.
- A failed batch is retried once, then reported.
- Nothing is written while the store is read-only.`
).join('\n\n')

export const RICH_REPLY = `# Order totals

A paragraph with **bold**, *italic*, ~~struck~~, \`inline code\`, a [web link](https://example.com) and a file link to [total.ts](src/orders/total.ts:3).

> Rounding belongs at the edge. Keep full precision inside.

## Code

\`\`\`ts
export function orderTotal(lines: Line[]): number {
  const total = lines.reduce((sum, line) => sum + line.price * line.quantity, 0)
  return Math.round(total * 100) / 100
}
\`\`\`

\`\`\`diff
- return total
+ return Math.round(total * 100) / 100
\`\`\`

\`\`\`bash
pnpm test tests/total.test.ts --reporter=verbose --a-very-long-flag-that-makes-this-line-scroll-sideways=true
\`\`\`

## Table

| File | Before | After | Notes |
| :--- | ---: | ---: | :--- |
| \`src/orders/total.ts\` | 8 | 9 | Rounds once |
| \`src/orders/discount.ts\` | 3 | 3 | Unchanged |
| \`tests/total.test.ts\` | 6 | 14 | Two more cases |

## Lists

- [x] Reproduce the bug
- [ ] Round the total
  - Nested item
    1. Numbered inside
    2. Second

Inline math $a^2 + b^2 = c^2$ and a block:

$$
\\sum_{i=1}^{n} p_i q_i
$$

\`\`\`mermaid
flowchart LR
  Cart --> Total --> Discount --> Receipt
\`\`\`

---

Last paragraph, after a rule.`

export const THOUGHT =
  'The total is a float sum, so the display bug is a rounding problem rather than a wrong price. I should check who else reads this value before I round it, because the discount code may depend on the unrounded number.'

export const PLAN = `# Round order totals

1. Round in \`orderTotal\`, after the loop.
2. Add a test for \`0.1 * 3\`.
3. Leave \`applyDiscount\` unchanged.

**Risk:** callers that compare raw floats. I found none.`

export const TEST_OUTPUT = Array.from(
  { length: 14 },
  (_, index) =>
    ` ✓ tests/orders/case-${index + 1}.test.ts (${index + 2} tests) ${20 + index * 3}ms\n`
)
  .concat('\n Test Files  14 passed (14)\n      Tests  133 passed (133)\n')
  .join('')

export const LONG_OUTPUT = Array.from(
  { length: 400 },
  (_, index) =>
    `[${String(index + 1).padStart(3, '0')}/400] compiled src/generated/module-${index + 1}.ts in ${(index * 7) % 90} ms\n`
).join('')

export const FAILED_OUTPUT = ` FAIL  tests/total.test.ts > rounds to cents
AssertionError: expected 0.30000000000000004 to be 0.3

- Expected  0.3
+ Received  0.30000000000000004

 ❯ tests/total.test.ts:9:34

 Test Files  1 failed | 13 passed (14)
      Tests  1 failed | 132 passed (133)
`

export const TOTAL_BEFORE = `export function orderTotal(lines: Line[]): number {
  let total = 0
  for (const line of lines) {
    total += line.price * line.quantity
  }
  return total
}`

export const TOTAL_AFTER = `export function orderTotal(lines: Line[]): number {
  let total = 0
  for (const line of lines) {
    total += line.price * line.quantity
  }
  return Math.round(total * 100) / 100
}`

export const ROUNDING_TEST = `import { expect, test } from './test-kit'
import { orderTotal } from '../src/orders/total'

test('rounds to cents', () => {
  expect(orderTotal([{ price: 0.1, quantity: 3 }])).toBe(0.3)
})
`
