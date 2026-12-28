/** Speaking and listening in the board's chat (DESIGN.md 99).
 *
 *  The same voice and microphone as the Experts page (DESIGN.md 41-45), kept
 *  here so the chat's store can feed it an answer as it is written, and the
 *  bar can show what it hears. What to do with a finished question, and with
 *  being spoken over, is the chat's to say (`wire`).
 */
import { create } from 'zustand'

import { api } from './api'
import { Talk, type TalkState } from './experts/talk'
import { SPEEDS, Voice } from './experts/voice'
import { useStore } from './store'

const ALOUD = 'mb_ask_aloud', SPEED = 'mb_xp_speed'
const stored = (k: string) => { try { return localStorage.getItem(k) } catch { return null } }
const store = (k: string, v: string) => { try { localStorage.setItem(k, v) } catch { /* private mode */ } }

interface ChatVoice {
  /** the voice can be heard; the microphone can be used - undefined until asked */
  speaks: boolean
  talk: boolean | undefined
  cast: string[]
  /** listening: off, waiting for you, hearing you, writing down what you said */
  state: TalkState
  heard: string
  speaking: boolean
  /** the words being spoken right now */
  part: string
  /** read answers aloud: always, never - or, unset, while the microphone is on */
  aloud: boolean | null
  speed: number
}

export const useVoice = create<ChatVoice>()(() => ({
  speaks: false, talk: undefined, cast: [], state: 'off', heard: '', speaking: false, part: '',
  aloud: stored(ALOUD) === null ? null : stored(ALOUD) === '1', speed: Number(stored(SPEED)) || 1,
}))

const voice = new Voice()
voice.speed = useVoice.getState().speed
voice.onPlaying = (speaking) => useVoice.setState(speaking ? { speaking } : { speaking, part: '' })
voice.onPart = (part) => useVoice.setState({ part })

let to: { ask(text: string): void; interrupt(): void; level(v: number): void } | null = null
export const wire = (w: typeof to) => { to = w }

/** is it set up on this computer? */
export async function checkVoice() {
  try {
    const v = await api.voice()
    useVoice.setState({ speaks: v.installed, cast: v.cast, talk: !!v.talk })
  } catch { useVoice.setState({ talk: false }) }
}

/** will the next answer be read aloud? */
export const readsAloud = (s = useVoice.getState()) => s.speaks && (s.aloud ?? s.state !== 'off')

const voiceOf = (name?: string) => name || useVoice.getState().cast[0] || 'af_heart'
export const speakBegin = (name?: string) => voice.begin(voiceOf(name))
export const speakFeed = (text: string) => voice.feed(text)
export const speakEnd = (text: string, after = '') => voice.end(text, after)
export const speakNow = (text: string, name?: string) => voice.say(text, voiceOf(name))
export const speakStop = () => voice.stop()

export function setAloud(aloud: boolean) {
  useVoice.setState({ aloud })
  store(ALOUD, aloud ? '1' : '0')
  if (!aloud) voice.stop()
}

export function nextSpeed() {
  const speed = SPEEDS[(SPEEDS.indexOf(useVoice.getState().speed) + 1) % SPEEDS.length] ?? 1
  useVoice.setState({ speed })
  voice.speed = speed
  store(SPEED, String(speed))
}

const say = (message: string) => useStore.getState().say(message, true)
let mic: Talk | null = null
/** the press being answered, until the microphone is made */
let asked: object | null = null

/** the microphone on: from now, just speak */
export async function listenStart() {
  if (mic || asked) return           // on already, or waiting to be allowed
  const mine = asked = {}
  if (!useVoice.getState().talk) await checkVoice()        // set up since the page opened?
  if (asked !== mine) return         // turned off, or the board left, meanwhile
  asked = null
  if (!useVoice.getState().talk) {
    say('Speaking needs a small download first: choose 6 (Set up the AI) in the Mindboard menu, then restart it')
    return
  }
  const talk = new Talk({
    state: (state) => {
      if (state === 'off' && mic === talk) mic = null
      useVoice.setState({ state })
    },
    level: (v) => to?.level(v),
    partial: (heard) => useVoice.setState({ heard }),
    turn: (text) => to?.ask(text),
    interrupt: () => { voice.stop(); to?.interrupt() },
    failed: say,
  })
  mic = talk
  try {
    await talk.start()
    if (mic !== talk) talk.stop()     // turned off, or the board left, while it was asking
  } catch {
    talk.stop()
    if (mic !== talk) return
    mic = null
    say('The microphone is not available. Check that the browser allows it for this page.')
  }
}

/** you have finished: do not wait for the pause that would say so */
export const listenDone = () => mic?.finish()
export const listenStop = () => { asked = null; const was = mic; mic = null; was?.stop() }
/** leaving the board: nothing goes on listening or speaking */
export const quiet = () => { listenStop(); voice.stop() }
