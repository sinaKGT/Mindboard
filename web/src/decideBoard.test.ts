import { describe, expect, it } from 'vitest'
import type { Tree } from './api'
import { resultText, treeOps } from './decideBoard'

const tree: Tree = {
  id: '0'.repeat(26), goal: 'Lose weight', next: null, group: null,
  steps: [
    { question: 'What stops you?', options: ['No time'], answer: 'No time', own: false, dx: 0 },
    { question: 'When?', options: [], answer: 'In the evening', own: true, dx: 9 },
  ],
  result: {
    title: 'Cook once', recommendation: 'Cook on Sunday.', summary: '', first_steps: ['Buy boxes', 'Pick a dish'],
    ticked: [1], because: [{ step: 2, why: 'evenings are full' }, { step: 9, why: 'nowhere' }],
    cards: [{ id: 'A', title: 'Here' }, { id: 'B', title: 'Gone' }], care: 'Ask a doctor.',
  },
}

describe('a tree saved to the board', () => {
  it('is one group, its cards linked in the order chosen', () => {
    const { ops, group } = treeOps(tree, [5, 6], 'P', () => true)
    const nodes = ops.flatMap((o) => (o.kind === 'node.create' ? [o.node] : []))
    const edges = ops.flatMap((o) => (o.kind === 'edge.create' ? [o.edge] : []))
    expect([group.type, group.parent, group.pos]).toEqual(['meta', 'P', [5, 6]])
    expect(nodes[0]).toBe(group)
    const inside = nodes.slice(1)
    expect(inside.map((n) => n.title)).toEqual(['Lose weight', 'What stops you?', 'When?', 'Cook once'])
    expect(inside.every((n) => n.parent === group.id)).toBe(true)
    expect(inside[2].content.text).toBe('In the evening')
    expect(edges.map((e) => [e.source, e.target, e.label])).toEqual([
      [inside[0].id, inside[1].id, 'then'], [inside[1].id, inside[2].id, 'then'], [inside[2].id, inside[3].id, 'so']])
  })

  it('writes the recommendation from what exists only', () => {
    const text = resultText(tree, (id) => id === 'A')
    expect(text).toContain('- **In the evening:** evenings are full')
    expect(text).not.toContain('nowhere')
    expect(text).toContain('- [ ] Buy boxes\n- [x] Pick a dish')
    expect(text).toContain('[[A]]')
    expect(text).not.toContain('[[B]]')
    expect(text).not.toContain('Summary')
    expect(text).not.toContain('What would change this')
  })

  it('says what would change it', () => {
    const r = { ...tree.result!, hinge: { step: 1, if: 'Money', then: 'Save first.' }, risk: 'You stop early.' }
    expect(resultText({ ...tree, result: r }, () => true)).toContain(
      '**What would change this**\n\n- **Money** instead of No time: Save first.\n- **What could go wrong:** You stop early.')
  })
})
