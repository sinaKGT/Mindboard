/** A finished decision tree as cards (DESIGN.md 96): one group holding the
 *  goal, a card for each question with its answer, linked in the order they
 *  were chosen, and the recommendation at the end. */
import type { Tree } from './api'
import { newEdge, newNode, type MNode, type Op } from './types'

const STEP_Y = 170
const WIDTH = 300

/** the recommendation as a card's text */
export function resultText(t: Tree, has: (id: string) => boolean): string {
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

/** everything the saved tree adds, as one undoable run */
export function treeOps(t: Tree, pos: [number, number], parent: string | null,
                        has: (id: string) => boolean): { ops: Op[]; group: MNode } {
  const group = newNode({
    pos, parent, type: 'meta', title: t.goal, content: { summary: t.result?.recommendation ?? '' },
  })
  const inside = (n: number, title: string, text: string, more: Partial<MNode> = {}) => newNode({
    pos: [0, n * STEP_Y], parent: group.id, title, content: { text }, size: [WIDTH, null], ...more,
  })
  const chain = [
    inside(0, t.goal, '', { style: { color: '#5b8def', tone: 'solid' } }),
    ...t.steps.map((s, i) => inside(i + 1, s.question, s.answer)),
  ]
  if (t.result) {
    chain.push(inside(0, t.result.title, resultText(t, has), {
      pos: [WIDTH + 140, 0], size: [440, null], provenance: 'ai', style: { color: '#5b8def', tone: 'tinted' },
    }))
  }
  // said in words: a chain of "relates to" says nothing about the order
  const edges = chain.slice(1).map((n, i) => newEdge(chain[i].id, n.id,
    { label: t.result && i === chain.length - 2 ? 'so' : 'then' }))
  return {
    group,
    ops: [
      { kind: 'node.create', node: group },
      ...chain.map((node): Op => ({ kind: 'node.create', node })),
      ...edges.map((edge): Op => ({ kind: 'edge.create', edge })),
    ],
  }
}
