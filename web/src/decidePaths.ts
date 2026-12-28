/** A decision tree and its second path (DESIGN.md 98), as plain data.
 *
 *  `tree.steps` is the path being followed. `tree.other` is one kept beside it:
 *  it shares the steps before `at` and gives another answer to that question.
 *  `left` says which side the kept one is drawn on, so going from one path to
 *  the other moves nothing. A comparison is kept as left (a) and right (b). */
import type { Tree, TreePath, TreeStep } from './api'

export const MOST = 20                       // questions in one path (decide.py MAX_STEPS)

/** the same answer, however it is typed */
export const alike = (a: string, b: string) =>
  a.trim().replace(/\s+/g, ' ').toLowerCase() === b.trim().replace(/\s+/g, ' ').toLowerCase()

export const pathOf = (p: TreePath): TreePath => ({ steps: p.steps, next: p.next, result: p.result })
export const bothDone = (t: Tree) => !!(t.result && t.other?.result)
/** both paths are finished and neither is chosen yet */
export const comparing = (t: Tree) => bothDone(t) && !t.chosen

export function sides(t: Tree): [TreePath, TreePath] | null {
  if (!t.other) return null
  return t.other.left ? [pathOf(t.other), pathOf(t)] : [pathOf(t), pathOf(t.other)]
}

/** follow the other path */
export function swap(t: Tree): Tree {
  if (!t.other) return t
  return { ...t, ...pathOf(t.other), other: { ...pathOf(t), at: t.other.at, left: !t.other.left } }
}

/** what another answer to question `i` would replace, to be said beforehand */
export function replaces(t: Tree, i: number): '' | 'this path' | 'the other path' {
  if (!t.other) return ''
  if (i < t.other.at) return 'the other path'
  return i < t.steps.length - 1 || t.result ? 'this path' : ''
}

/** Question `i` answered. The next question's answer carries the path on; a
 *  different answer to an earlier one starts a second path and keeps the first. */
export function answered(t: Tree, i: number, step: TreeStep): Tree {
  const { other } = t
  if (other && i === other.at && alike(other.steps[i].answer, step.answer)) return swap(t)
  const fresh = { steps: [...t.steps.slice(0, i), step], next: null, result: null }
  const now = { ...t, ...fresh, compare: null, chosen: false, group: null, saved: false }
  if (i >= t.steps.length || (other && i >= other.at)) return now
  // an answer with nothing after it is only put right
  if (i === t.steps.length - 1 && !t.result) return now
  return { ...now, other: { ...pathOf(t), at: i, left: true } }
}

/** the two finished paths set side by side, left (a) and right (b): the model's
 *  points, then what each recommendation already says of itself */
export function compared(t: Tree) {
  const pair = sides(t)
  if (!pair || !bothDone(t)) return null
  const [a, b] = pair.map((p) => ({ answer: p.steps[t.other!.at].answer, result: p.result! }))
  return {
    a, b, title: t.compare?.depends ? `It depends on ${t.compare.depends}` : 'Two ways to go',
    rows: [...(t.compare?.differ ?? []).filter((d) => !['could go wrong', 'first step'].includes(d.what.toLowerCase())),
      ...(a.result.risk && b.result.risk ? [{ what: 'Could go wrong', a: a.result.risk, b: b.result.risk }] : []),
      { what: 'First step', a: a.result.first_steps[0], b: b.result.first_steps[0] }].filter((r) => r.a !== r.b),
    same: t.compare?.same ?? [],
  }
}

/** a line under the decision's name in the list */
export function status(t: Tree): string {
  if (comparing(t)) return 'Two ways to compare'
  const r = t.result
  if (r?.ticked.length) return `${r.ticked.length} of ${r.first_steps.length} steps done`
  if (t.saved) return `Saved to ${t.board_title}`
  if (r) return 'Finished'
  const n = t.steps.length
  return n ? `Stopped after ${n} answer${n === 1 ? '' : 's'}` : 'No answers yet'
}
