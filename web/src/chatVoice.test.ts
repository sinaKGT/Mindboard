import { beforeEach, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ voice: vi.fn() }))
const made = vi.hoisted(() => [] as { on: boolean; allow: () => void }[])
vi.mock('./api', () => ({ api }))
vi.mock('./store', () => ({ useStore: { getState: () => ({ say: () => {} }) } }))
vi.mock('./experts/voice', () => ({ SPEEDS: [1], Voice: class { stop() {} } }))
vi.mock('./experts/talk', () => ({ Talk: class {
  on = false
  allow = () => {}
  constructor(private ev: any) { made.push(this) }
  start() { return new Promise<void>((ok) => { this.allow = () => { this.on = true; this.ev.state('waiting'); ok() } }) }
  stop() { this.on = false; this.ev.state('off') }
} }))
const { listenStart, listenStop, useVoice } = await import('./chatVoice')
const ready = { installed: true, cast: [], talk: true }

beforeEach(() => { listenStop(); made.length = 0; useVoice.setState({ talk: undefined, state: 'off' }) })

it('two quick presses make one microphone', async () => {
  api.voice.mockResolvedValue(ready)
  const both = [listenStart(), listenStart()]
  await vi.waitFor(() => expect(made.length).toBe(1))
  made[0].allow()
  await Promise.all(both)
  expect(made.length).toBe(1)
  listenStop()
  expect(made[0].on).toBe(false)
})

it('left while it was still being asked for, it does not stay on', async () => {
  let answer = (_: unknown) => {}
  api.voice.mockReturnValue(new Promise((r) => { answer = r }))
  const early = listenStart()
  listenStop()
  answer(ready)
  await early
  expect(made.length).toBe(0)

  const late = listenStart()
  await vi.waitFor(() => expect(made.length).toBe(1))
  listenStop()
  made[0].allow()                       // the browser's question answered after leaving
  await late
  expect(made[0].on).toBe(false)
  expect(useVoice.getState().state).toBe('off')
})
