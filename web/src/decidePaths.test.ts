import { describe, expect, it } from 'vitest'
import type { Tree, TreeResult, TreeStep } from './api'
import { answered, compared, comparing, replaces, sides, status, swap } from './decidePaths'

const step = (question: string, answer: string): TreeStep => ({ question, answer, options: ['x'], own: false, dx: 0 })
const result = (title: string, ticked: number[] = []): TreeResult => ({ title, recommendation: 'R', summary: '', because: [],
  first_steps: [`${title} 1`, `${title} 2`], ticked, cards: [], care: '', risk: `${title} risk` })
const tree = (more: Partial<Tree> = {}): Tree => ({ id: 'T', board: 'B', goal: 'g', group: null, next: null, other: null,
  compare: null, chosen: false, steps: [step('Q1', 'a'), step('Q2', 'b'), step('Q3', 'c')], result: result('First'), ...more })
const said = (p: { steps: TreeStep[] }) => p.steps.map((s) => s.answer).join('')

describe('What if', () => {
  it('another answer keeps the first path beside the new one', () => {
    const t = answered(tree({ group: 'G' }), 1, step('Q2', 'z'))
    expect([said(t), said(t.other!), t.other!.at, t.result, t.group]).toEqual(['az', 'abc', 1, null, null])
    expect(t.other!.result!.title).toBe('First')
    expect(sides(t)!.map(said)).toEqual(['abc', 'az'])
    const s = swap(t)
    expect([said(s), said(s.other!), sides(s)!.map(said)]).toEqual(['abc', 'az', ['abc', 'az']])
  })

  it('carries on without a second path, and only corrects an answer with nothing after it', () => {
    const t = answered(tree({ result: null }), 3, step('Q4', 'd'))
    expect([said(t), t.other]).toEqual(['abcd', null])
    expect(answered(tree({ result: null }), 2, step('Q3', 'z')).other).toBeNull()
    expect(said(answered(tree(), 2, step('Q3', 'z')).other!)).toBe('abc')
  })

  it('goes to the other path when its own answer is given, and keeps two at most', () => {
    const t = answered(tree(), 1, step('Q2', 'z'))
    expect(said(answered(t, 1, step('Q2', 'b')))).toBe('abc')
    expect(said(answered(t, 1, step('Q2', ' B ')))).toBe('abc')
    // a third answer where they part replaces this path, not the one kept
    expect([said(answered(t, 1, step('Q2', 'y'))), said(answered(t, 1, step('Q2', 'y')).other!)]).toEqual(['ay', 'abc'])
    // one before that is a new parting: this path is kept, the other goes
    const u = answered(t, 0, step('Q1', 'k'))
    expect([said(u), said(u.other!), u.other!.at]).toEqual(['k', 'az', 0])
    expect([replaces(tree(), 0), replaces(t, 0), replaces(t, 1), replaces({ ...t, result: result('S') }, 1)])
      .toEqual(['', 'the other path', '', 'this path'])
  })

  it('compares two finished paths, with or without the model', () => {
    const t = { ...answered(tree(), 1, step('Q2', 'z')), result: result('Second') }
    expect(comparing(t)).toBe(true)
    expect(compared(t)!.title).toBe('Two ways to go')
    expect(compared(t)!.rows).toEqual([{ what: 'Could go wrong', a: 'First risk', b: 'Second risk' },
      { what: 'First step', a: 'First 1', b: 'Second 1' }])
    expect(compared({ ...t, result: { ...result('Second'), first_steps: ['First 1'] } })!.rows).toHaveLength(1)
    expect(compared(swap(t))!.a.result.title).toBe('First')
    expect(comparing({ ...t, chosen: true })).toBe(false)
  })

  it('says how far each decision is', () => {
    const t = { ...answered(tree(), 1, step('Q2', 'z')), result: result('Second') }
    expect([status(t), status(tree({ result: result('F', [0]) })), status(tree({ saved: true, board_title: 'Music' })), status(tree()),
      status(tree({ result: null })), status(tree({ result: null, steps: [step('q', 'a')] })), status(tree({ result: null, steps: [] }))])
      .toEqual(['Two ways to compare', '1 of 2 steps done', 'Saved to Music', 'Finished', 'Stopped after 3 answers',
        'Stopped after 1 answer', 'No answers yet'])
  })
})
