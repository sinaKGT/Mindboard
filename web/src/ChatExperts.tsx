/** Experts in the board's chat (DESIGN.md 99): who answers, chosen from the
 *  sign at the start of the bar; an expert made or changed in the same small
 *  panel; its plan while it works. The Experts page (DESIGN.md 40) holds the
 *  same experts.
 */
import { useEffect, useRef, useState } from 'react'

import { api, type Expert } from './api'
import { CHOOSE, useAsk, type Turn } from './askStore'
import { speakNow, speakStop, useVoice } from './chatVoice'
import { firstExpert, stages, voiceName, type By } from './expertTurn'
import { Icon } from './icons'
import { useStore } from './store'
import type { BoardMeta } from './types'

type Drawn = Pick<By, 'shape' | 'colour'>
/** the sign the server gives a first expert (experts.py, DESIGN.md 40) */
const FIRST: Drawn = { shape: 'ankh', colour: '#f0c070' }

/** a sign in a disc of its own colour; without an expert, the board's ankh */
export function Sign({ of, icon, small }: { of?: Drawn; icon?: string; small?: boolean }) {
  return (
    <span className={`who ${small ? 'small' : ''}`} aria-hidden
      style={of?.colour ? { '--who': of.colour } as React.CSSProperties : undefined}>
      <Icon name={icon ?? of?.shape ?? 'ankh'} size={small ? 12 : 16} />
    </span>
  )
}

/** the board, the experts, whoever knows, and a new one - over the bar */
export function ExpertMenu({ onClose, tools, large }: {
  /** over the expanded chat's wider bar */
  large?: boolean
  /** `back`: closed from the keyboard, or by a choice - on to the question */
  onClose: (back: boolean) => void; tools?: React.ReactNode
}) {
  const experts = useAsk((s) => s.experts)
  const chosen = useAsk((s) => s.expert)
  const boardId = useStore((s) => s.boardId)
  const title = useStore((s) => s.board?.title ?? '')
  const [editing, setEditing] = useState<Expert | 'new' | null>(null)
  const [making, setMaking] = useState(false)
  const box = useRef<HTMLDivElement>(null)

  useEffect(() => { void useAsk.getState().loadExperts() }, [])
  // a press anywhere else closes it
  useEffect(() => {
    const away = (e: PointerEvent) => {
      const t = e.target as Element
      if (!box.current?.contains(t) && !t.closest?.('.bar-pick')) onClose(false)
    }
    document.addEventListener('pointerdown', away, true)
    return () => document.removeEventListener('pointerdown', away, true)
  }, [onClose])
  useEffect(() => {
    if (!editing) box.current?.querySelector<HTMLElement>('[aria-checked=true]')?.focus()
  }, [editing])

  const pick = (id: string) => { useAsk.getState().setExpert(id); onClose(true) }
  const keys = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation()
      if (editing) setEditing(null); else onClose(true)
      return
    }
    if (editing || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return
    e.preventDefault()
    const all = [...box.current!.querySelectorAll<HTMLElement>('.who-main:not(:disabled)')]
    const at = all.indexOf((document.activeElement as Element)?.closest('.who-row')?.querySelector('.who-main') as HTMLElement)
    all[e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1
      : (at + (e.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length]?.focus()
  }
  /** the expert offered on a first visit, made as it is */
  const makeFirst = async () => {
    if (!boardId || making) return
    setMaking(true)
    try {
      const made = await api.createExpert(firstExpert({ id: boardId, title }))
      await useAsk.getState().loadExperts()
      pick(made.id)
    } catch (e: any) { useStore.getState().say(e.message || 'could not make the expert', true); setMaking(false) }
  }

  if (editing) {
    return (
      <div className={`who-menu who-form ${large ? 'large' : ''} nodrag nopan nowheel`} ref={box} role="dialog" onKeyDown={keys}
        aria-label={editing === 'new' ? 'New expert' : 'Change expert'}>
        <ExpertForm expert={editing === 'new' ? null : editing}
          onDone={(id) => { if (id && editing === 'new') pick(id); else setEditing(null) }} />
      </div>
    )
  }
  const row = (id: string, name: string, under: string, sign: React.ReactNode, on: () => void, extra?: React.ReactNode, off = false) => (
    <div key={id} className={`who-row ${chosen === id ? 'on' : ''}`}>
      <button className="who-main" role="menuitemradio" aria-checked={chosen === id} disabled={off} onClick={on}>
        {sign}
        <span className="who-words"><b>{name}</b>{under ? <small>{under}</small> : null}</span>
      </button>
      {extra}
    </div>
  )
  const pen = (label: string, on: () => void) => (
    <button className="icon-btn who-pen" aria-label={label} onClick={on}><Icon name="pen" size={14} /></button>
  )
  return (
    <div className={`who-menu ${large ? 'large' : ''} nodrag nopan nowheel`} ref={box} role="menu" aria-label="Who answers" onKeyDown={keys}>
      {row('', 'This board', title, <Sign />, () => pick(''))}
      {experts.map((e) => row(e.id, e.name,
        e.boards.map((b) => b.title).join(', ') || 'Its boards are gone', <Sign of={e} />, () => pick(e.id),
        pen(`Change ${e.name}`, () => setEditing(e)), !e.cards))}
      {!experts.length && boardId ? row('first', firstExpert({ id: boardId, title }).name, title,
        <Sign of={FIRST} />, () => void makeFirst(),
        pen('Change it first', () => setEditing('new')), making) : null}
      <div className="who-sep" role="separator" />
      {experts.length > 1 ? row(CHOOSE, 'Choose for me', '', <Sign icon="sparkle" />, () => pick(CHOOSE)) : null}
      <div className="who-row">
        <button className="who-main" role="menuitem" onClick={() => setEditing('new')}>
          <Sign icon="plus" /><span className="who-words"><b>New expert</b></span>
        </button>
      </div>
      {tools}
    </div>
  )
}

function ExpertForm({ expert, onDone }: { expert: Expert | null; onDone: (id: string | null) => void }) {
  const boardId = useStore((s) => s.boardId)
  const title = useStore((s) => s.board?.title ?? '')
  const speaks = useVoice((s) => s.speaks)
  const cast = useVoice((s) => s.cast)
  const start = expert ? { name: expert.name, brief: expert.brief, boards: expert.boards.map((b) => b.id) }
    : firstExpert({ id: boardId ?? '', title })
  const [name, setName] = useState(start.name)
  const [brief, setBrief] = useState(start.brief)
  const [boards, setBoards] = useState(start.boards)
  const [voice, setVoice] = useState(expert?.voice ?? '')
  const [all, setAll] = useState<BoardMeta[]>([])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [sure, setSure] = useState(false)
  const first = useRef<HTMLInputElement>(null)
  useEffect(() => {
    first.current?.focus()
    // the open board first: it is the one you mean
    void api.listBoards().then((l) => setAll([...l].sort((a, b) => Number(b.id === boardId) - Number(a.id === boardId))))
      .catch((e) => setError(e.message || 'could not read your boards'))
    return speakStop
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const run = async (what: () => Promise<string | null>) => {
    if (busy) return
    setBusy(true); setError('')
    try {
      const id = await what()
      await useAsk.getState().loadExperts()
      onDone(id)
    } catch (e: any) { setError(e.message || 'could not save'); setBusy(false) }
  }
  const save = () => run(async () => {
    const d = { name, brief, boards, ...(voice ? { voice } : {}) }
    return (await (expert ? api.updateExpert(expert.id, d) : api.createExpert(d))).id
  })
  const remove = () => (sure ? void run(async () => { await api.deleteExpert(expert!.id); return null }) : setSure(true))

  return (
    <form onSubmit={(e) => { e.preventDefault(); void save() }}>
      <div className="who-head">
        <Sign small of={expert ?? undefined} icon={expert ? undefined : 'plus'} />
        <b>{expert ? 'Change expert' : 'New expert'}</b>
        <button type="button" className="icon-btn" aria-label="Close" onClick={() => onDone(null)}><Icon name="x" size={14} /></button>
      </div>
      <div className="who-fields">
        <label>Name<input ref={first} value={name} maxLength={60} onChange={(e) => setName(e.target.value)} /></label>
        <label>Good at<input value={brief} maxLength={600} placeholder="Finding the right notes and saying why"
          onChange={(e) => setBrief(e.target.value)} /></label>
        <fieldset><legend>Knows</legend>
          <div className="who-boards">
            {all.map((b) => (
              <label key={b.id}>
                <input type="checkbox" checked={boards.includes(b.id)} onChange={(e) => setBoards(e.target.checked
                  ? [...boards, b.id] : boards.filter((x) => x !== b.id))} />
                <span>{b.title}</span>
                <small>{b.node_count.toLocaleString()} card{b.node_count === 1 ? '' : 's'}</small>
              </label>
            ))}
          </div>
        </fieldset>
        {speaks ? (
          <fieldset><legend>Voice</legend>
            <div className="who-voices">
              {cast.map((v) => (
                <button key={v} type="button" className={`bar-chip ${voice === v ? 'on' : ''}`} aria-pressed={voice === v}
                  onClick={() => { setVoice(v); speakNow(`Hello, I am ${name.trim() || voiceName(v)}.`, v) }}>
                  <Icon name="speaker" size={12} /> {voiceName(v)}
                </button>
              ))}
            </div>
          </fieldset>
        ) : null}
        {error ? <div className="ask-error" role="alert">{error}</div> : null}
      </div>
      <div className="who-foot">
        {expert ? <button type="button" className="who-btn danger" onClick={remove} disabled={busy}
          onBlur={() => setSure(false)}>{sure ? 'Delete it?' : 'Delete'}</button> : null}
        <button type="button" className="who-btn" onClick={() => onDone(null)}>Cancel</button>
        <button className="who-btn go" disabled={busy || !name.trim() || !boards.length}>Save</button>
      </div>
    </form>
  )
}

/** an expert at work: its plan, a step at a time; folded once it has answered */
export function ExpertSteps({ turn, cite }: { turn: Turn; cite: (text: string) => React.ReactNode }) {
  const [open, setOpen] = useState(false)
  if (turn.mode !== 'expert') return null
  if (!turn.text && !turn.error && turn.status !== 'done' && turn.status !== 'stopped') {
    return (
      <div className="xsteps" role="status">
        {stages(turn).map((s, i) => (
          <div key={i} className={`xstep ${s.state}`}>
            {s.state === 'done' ? <Icon name="check" size={14} /> : <span className="xring" />}
            <span className="xwhat">{s.what}</span>
            {s.note ? <small>{s.note}</small> : null}
          </div>
        ))}
      </div>
    )
  }
  const steps = turn.plan?.steps ?? []
  if (!steps.length) return null
  return (
    <>
      <button className="thinking-toggle xfold" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {open ? 'Hide the steps' : `${steps.length} step${steps.length === 1 ? '' : 's'}`}
      </button>
      {open ? <div className="xsteps">
        {steps.map((s, i) => (
          <div key={i} className="xfound"><b>{s.what}</b>{s.text ? cite(s.text) : null}</div>
        ))}
      </div> : null}
    </>
  )
}
