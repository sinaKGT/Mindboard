import { beforeEach, expect, it, vi } from 'vitest'

const expert = { id: 'e1', name: 'Engineer', shape: 'obelisk', colour: '#f0c070', voice: 'bf_emma', brief: '',
  cards: 3, boards: [{ id: 'b1', title: 'RAG', cards: 3 }] }
const api = vi.hoisted(() => ({
  experts: vi.fn(), guide: vi.fn(), ask: vi.fn(), askExpert: vi.fn(), askStop: vi.fn(async () => ({})), voice: vi.fn(),
}))
vi.mock('./api', () => ({ api }))
vi.stubGlobal('sessionStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} })
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} })
const { CHOOSE, useAsk } = await import('./askStore')

const answers = async (_: string, __: unknown, on: (n: string, d: any) => void) => {
  on('plan', { reading: 'r', steps: [{ work_out: 'one' }, { work_out: 'two' }] })
  on('step', { i: 0, status: 'running' })
  on('step', { i: 0, status: 'running', looked_at: 4 })
  on('step', { i: 0, status: 'done', text: 'found', looked_at: 4, where: { c1: { board: 'b2', title: 'Far' } } })
  on('context', { cards: ['c1', 'c2'], where: { c2: { board: 'b1', title: 'Near' } } })
  on('text', { text: 'Hello.' })
  on('done', { answer: 'Hello.', board: 'Hello.', beyond: '', cited: ['c1'], dropped: [], nexts: ['and?'] })
}
beforeEach(() => {
  Object.values(api).forEach((f) => f.mockClear())
  api.experts.mockResolvedValue({ experts: [expert, { ...expert, id: 'e2', name: 'Coach' }] })
  api.askExpert.mockImplementation(answers)
  useAsk.setState({ boardId: 'b1', turns: [], expert: '', explain: false, own: true, busy: false, branches: [], active: null,
    experts: [expert, { ...expert, id: 'e2', name: 'Coach' }] as any })
})
const last = () => useAsk.getState().turns.at(-1)!

it('asks the chosen expert, whatever Board off says', async () => {
  useAsk.getState().setExpert('e1')
  await useAsk.getState().send('why?')
  expect(api.ask).not.toHaveBeenCalled()
  expect(last()).toMatchObject({ text: 'Hello.', status: 'done', mode: 'expert', by: { id: 'e1', name: 'Engineer' }, used: 2 })
  expect(last().where).toEqual({ c1: { board: 'b2', title: 'Far' }, c2: { board: 'b1', title: 'Near' } })
  expect(last().plan!.steps.map((s) => [s.status, s.looked])).toEqual([['done', 4], ['waiting', undefined]])
})

it('lets the guide choose, without holding the model for its reasons', async () => {
  api.guide.mockResolvedValue({ picked: [{ id: 'e2' }], why: '' })
  useAsk.getState().setExpert(CHOOSE)
  await useAsk.getState().send('why?')
  expect(api.guide).toHaveBeenCalledWith('why?', false)
  expect(api.askExpert.mock.calls[0][0]).toBe('e2')
  expect(last()).toMatchObject({ chosen: true, by: { name: 'Coach' } })
})

it('stopped while choosing, it asks nobody', async () => {
  let go = (_: unknown) => {}
  api.guide.mockReturnValue(new Promise((r) => { go = r }))
  useAsk.getState().setExpert(CHOOSE)
  const sent = useAsk.getState().send('why?')
  useAsk.getState().stop()
  go({ picked: [{ id: 'e2' }] })
  await sent
  expect(api.askExpert).not.toHaveBeenCalled()
  expect(last().status).toBe('stopped')
  expect(useAsk.getState().busy).toBe(false)
})

it('a card action and Explain more stay with the board', async () => {
  api.ask.mockImplementation(async (_b: string, _q: unknown, on: any) => on('done', { answer: 'x', cited: [], dropped: [] }))
  useAsk.getState().setExpert('e1')
  await useAsk.getState().send('q', [], true, { task: 'explain', label: 'Explain', doing: '' })
  useAsk.setState({ explain: true })
  await useAsk.getState().send('more')
  expect(api.ask).toHaveBeenCalledTimes(2)
  expect((api.ask.mock.calls[1] as any)[1]).toMatchObject({ explain: true, own: false })
  expect(api.askExpert).not.toHaveBeenCalled()
})

it('goes back to the board when the expert is gone', async () => {
  useAsk.getState().setExpert('e1')
  api.experts.mockResolvedValue({ experts: [] })
  await useAsk.getState().loadExperts()
  expect(useAsk.getState().expert).toBe('')
})

it('a question spoken over an answer takes its place', async () => {
  api.askExpert.mockImplementationOnce((_i: string, _q: unknown, on: any, signal: AbortSignal) => new Promise((_ok, no) => {
    on('text', { text: 'Long ' }); signal.addEventListener('abort', () => no(new Error('aborted')))
  }))
  useAsk.getState().setExpert('e1')
  void useAsk.getState().send('first')
  await useAsk.getState().askSpoken('second')
  const t = useAsk.getState().turns
  expect(t.map((x) => x.text)).toEqual(['first', 'Long ', 'second', 'Hello.'])
  expect(t[1].status).toBe('stopped')
})

it('leaving the board mid-answer keeps it there, and out of the next board', async () => {
  const kept: Record<string, string> = {}
  vi.stubGlobal('sessionStorage', { getItem: (k: string) => kept[k] ?? null, setItem: (k: string, v: string) => { kept[k] = v }, removeItem: () => {} })
  api.askExpert.mockImplementationOnce((_i: string, _q: unknown, on: any, signal: AbortSignal) => new Promise((_ok, no) => {
    on('text', { text: 'Half ' })
    signal.addEventListener('abort', () => { on('text', { text: 'late' }); no(new Error('aborted')) })
  }))
  useAsk.getState().setExpert('e1')
  const sent = useAsk.getState().send('first')
  useAsk.getState().load('b2')
  await sent
  expect(useAsk.getState().turns).toEqual([])
  expect(useAsk.getState().busy).toBe(false)
  useAsk.getState().load('b1')
  expect(useAsk.getState().turns.map((t) => [t.text, t.status])).toEqual([['first', undefined], ['Half ', 'stopped']])
  expect(useAsk.getState().expert).toBe('e1')
})
