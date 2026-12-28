/** An expert's answer in the board's chat (DESIGN.md 99): who gave it, its
 *  plan as it runs, and what to say it is doing before its first word. Kept
 *  apart from the page, and tested here. */
import type { Turn } from './askStore'

/** who answered: enough to draw it later, even if the expert is gone */
export interface By { id: string; name: string; shape: string; colour: string }

/** where each card is, and its picture or PDF if it has one (DESIGN.md 48) */
export type Where = Record<string, { board: string; title: string; pic?: string; pdf?: string; file?: string }>

/** a step of its plan (DESIGN.md 47), as it runs */
export interface PlanStep { what: string; status: 'waiting' | 'running' | 'done' | 'stopped'; text?: string; looked?: number }
export interface Plan { reading: string; steps: PlanStep[] }

export interface Stage { what: string; state: 'done' | 'now' | 'next' | 'off'; note: string }

const cards = (n: number) => `${n} card${n === 1 ? '' : 's'}`

/** what an expert is doing, step by step, until its answer begins */
export function stages(t: Turn): Stage[] {
  const now = (what: string, note = ''): Stage[] => [{ what, state: 'now', note }]
  if (!t.by) return now('Finding who knows this')
  if (t.status === 'loading') return now('Starting the model')
  if (t.looking) return now('Looking at your picture')
  const steps = t.plan?.steps ?? []
  if (!steps.length) return t.used === undefined ? now('Reading your question') : now('Writing the answer', cards(t.used))
  const rows = steps.map((s): Stage => ({
    what: s.what,
    state: s.status === 'done' ? 'done' : s.status === 'running' ? 'now' : s.status === 'stopped' ? 'off' : 'next',
    note: s.status === 'running' ? (s.looked ? `Reading ${cards(s.looked)}` : 'Reading') : s.looked ? cards(s.looked) : '' }))
  const all = steps.every((s) => s.status === 'done')
  return [...rows, { what: 'Writing the answer', state: all ? 'now' : 'next', note: all && t.used ? cards(t.used) : '' }]
}

/** Should this answer say who gave it? When the guide chose, and whenever more
 *  than one has answered in the conversation. */
export function named(turns: Turn[], i: number): boolean {
  if (turns[i]?.mode === 'expert' && !turns[i].by) return false      // still finding who
  if (turns[i]?.chosen && turns[i].by) return true
  const who = new Set(turns.filter((t) => t.role === 'assistant').map((t) => t.by?.id ?? ''))
  return who.size > 1
}

/** the next expert's name and boards, offered ready to make: the open board's own */
export const firstExpert = (board: { id: string; title: string }) =>
  ({ name: `${board.title.trim().slice(0, 53) || 'Board'} expert`, brief: '', boards: [board.id] })

/** a voice's name as a person's: af_heart is Heart */
export const voiceName = (id: string) => {
  const n = id.split('_').pop() ?? id
  return n.charAt(0).toUpperCase() + n.slice(1)
}
