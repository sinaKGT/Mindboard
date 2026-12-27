/** A finished decision tree as cards (DESIGN.md 96): one group holding the
 *  goal, a card for each question with its answer, linked in the order they
 *  were chosen, and the recommendation at the end. Two paths not yet chosen
 *  between stand side by side, with the comparison under them (DESIGN.md 98). */
import type { Tree, TreePath } from './api'
import { compared, comparing, sides } from './decidePaths'
import { newEdge, newNode, type MEdge, type MNode, type Op } from './types'

const STEP_Y = 170
const WIDTH = 300
const RESULT = 440
const PART = 80                              // more room where two paths part, so each line runs down

/** the recommendation as a card's text */
export function resultText(t: TreePath, has: (id: string) => boolean): string {
  const r = t.result
  if (!r) return ''
  const parts = [r.recommendation]
  if (r.summary) parts.push(`**Summary**\n\n${r.summary}`)
  const why = r.because.filter((b) => t.steps[b.step - 1])
  if (why.length) {
    parts.push(`**Because you chose**\n\n${why.map((b) => `- **${t.steps[b.step - 1].answer}:** ${b.why}`).join('\n')}`)
  }
  const h = r.hinge && t.steps[r.hinge.step - 1] ? r.hinge : null
  if (h || r.risk) {
    parts.push(`**What would change this**\n\n${[
      h && `- **${h.if}** instead of ${t.steps[h.step - 1].answer}: ${h.then}`,
      r.risk && `- **What could go wrong:** ${r.risk}`].filter(Boolean).join('\n')}`)
  }
  parts.push(`**First steps**\n\n${r.first_steps.map((s, i) => `- [${r.ticked.includes(i) ? 'x' : ' '}] ${s}`).join('\n')}`)
  const cards = r.cards.filter((c) => has(c.id))
  if (cards.length) parts.push(`**From your cards**\n\n${cards.map((c) => `- [[${c.id}]]`).join('\n')}`)
  if (r.care) parts.push(`> [!note]\n> ${r.care}`)
  return parts.join('\n\n')
}

/** the comparison as a card's text */
function compareText(c: NonNullable<ReturnType<typeof compared>>): string {
  const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\s+/g, ' ')
  const row = (...cells: string[]) => `| ${cells.map(cell).join(' | ')} |`
  const parts = c.rows.length ? [[row('', c.a.answer, c.b.answer), '| --- | --- | --- |',
    ...c.rows.map((r) => row(r.what, r.a, r.b))].join('\n')] : []
  if (c.same.length) parts.push(`**The same either way**\n\n${c.same.map((s) => `- ${s}`).join('\n')}`)
  return parts.join('\n\n')
}

/** everything the saved tree adds, as one undoable run */
export function treeOps(t: Tree, pos: [number, number], parent: string | null,
                        has: (id: string) => boolean): { ops: Op[]; group: MNode } {
  const c = comparing(t) ? compared(t) : null
  const group = newNode({
    pos, parent, type: 'meta', title: t.goal, content: { summary: c?.title ?? t.result?.recommendation ?? '' },
  })
  const inside = (n: number, title: string, text: string, more: Partial<MNode> = {}) => newNode({
    pos: [0, n * STEP_Y], parent: group.id, title, content: { text }, size: [WIDTH, null], ...more,
  })
  const advice = (p: TreePath, at: [number, number]) => inside(0, p.result!.title, resultText(p, has), {
    pos: at, size: [RESULT, null], provenance: 'ai', style: { color: '#5b8def', tone: 'tinted' },
  })
  const nodes: MNode[] = [], edges: MEdge[] = []
  /** a card after another; said in words, as "relates to" says nothing about the order */
  const add = (n: MNode, after?: MNode, label = 'then') => {
    nodes.push(n)
    if (after) edges.push(newEdge(after.id, n.id, { label }))
    return n
  }
  let end = add(inside(0, t.goal, '', { style: { color: '#5b8def', tone: 'solid' } }))
  if (!c) {
    t.steps.forEach((s, i) => { end = add(inside(i + 1, s.question, s.answer), end) })
    if (t.result) add(advice(t, [WIDTH + 140, 0]), end, 'so')
  } else {
    const at = t.other!.at, pair = sides(t)!
    t.steps.slice(0, at).forEach((s, i) => { end = add(inside(i + 1, s.question, s.answer), end) })
    const deepest = Math.max(...pair.map((p) => p.steps.length))
    const ends = pair.map((p, side) => {
      const x = (side ? 1 : -1) * (WIDTH / 2 + 40)
      let last = end
      p.steps.slice(at).forEach((s, i) => {
        last = add(inside(0, s.question, s.answer, { pos: [x, (at + 1 + i) * STEP_Y + PART] }), last)
      })
      return add(advice(p, [side ? x + WIDTH + 120 : x - RESULT - 120, (at + 1) * STEP_Y + PART]), last, 'so')
    })
    const sum = add(inside(0, c.title, compareText(c), {
      pos: [(WIDTH - 560) / 2, (deepest + 1) * STEP_Y + PART + 60], size: [560, null], provenance: 'ai' }))
    ends.forEach((e) => edges.push(newEdge(e.id, sum.id, { label: 'compared' })))
  }
  return {
    group,
    ops: [
      { kind: 'node.create', node: group },
      ...nodes.map((node): Op => ({ kind: 'node.create', node })),
      ...edges.map((edge): Op => ({ kind: 'edge.create', edge })),
    ],
  }
}
