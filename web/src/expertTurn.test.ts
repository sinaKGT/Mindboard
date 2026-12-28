import { describe, expect, it } from 'vitest'
import type { Turn } from './askStore'
import { firstExpert, named, stages, voiceName } from './expertTurn'

const by = { id: 'e1', name: 'Engineer', shape: 'obelisk', colour: '#f0c070' }
const turn = (t: Partial<Turn>): Turn => ({ role: 'assistant', text: '', status: 'reading', mode: 'expert', by, ...t })

describe('what an expert is doing', () => {
  it('says so from the first moment', () => {
    expect(stages(turn({ by: undefined }))[0].what).toBe('Finding who knows this')
    expect(stages(turn({}))[0]).toMatchObject({ what: 'Reading your question', state: 'now' })
    expect(stages(turn({ status: 'loading' }))[0].what).toBe('Starting the model')
    expect(stages(turn({ used: 1 }))[0]).toMatchObject({ what: 'Writing the answer', note: '1 card' })
  })
  it('goes through its plan, then the answer', () => {
    const plan = (...status: any[]) => ({ reading: '', steps: status.map((s, i) => ({ what: `step ${i}`, status: s, looked: s === 'waiting' ? undefined : 6 })) })
    expect(stages(turn({ plan: plan('done', 'running', 'waiting') })).map((s) => [s.state, s.note]))
      .toEqual([['done', '6 cards'], ['now', 'Reading 6 cards'], ['next', ''], ['next', '']])
    expect(stages(turn({ plan: plan('done', 'done'), used: 12 })).at(-1)).toEqual({ what: 'Writing the answer', state: 'now', note: '12 cards' })
    expect(stages(turn({ plan: plan('stopped') }))[0].state).toBe('off')
  })
})

describe('who gave an answer', () => {
  const q: Turn = { role: 'user', text: 'q' }
  it('is said only when it could be another', () => {
    expect(named([q, turn({})], 1)).toBe(false)
    expect(named([q, turn({ chosen: true })], 1)).toBe(true)
    const both = [q, { ...turn({}), by: undefined, mode: 'search' as const }, q, turn({})]
    expect([named(both, 1), named(both, 3)]).toEqual([true, true])
    expect(named([...both, q, turn({ by: undefined })], 5)).toBe(false)
  })
})

it('offers the open board as the first expert', () => {
  expect(firstExpert({ id: 'b', title: 'Health' })).toEqual({ name: 'Health expert', brief: '', boards: ['b'] })
  expect(firstExpert({ id: 'b', title: 'x'.repeat(200) }).name.length).toBeLessThanOrEqual(60)
  expect(voiceName('bm_george')).toBe('George')
})
