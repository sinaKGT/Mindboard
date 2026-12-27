/** The decision tree page (DESIGN.md 96), over the board.
 *
 *  From a goal, one question at a time: pick an answer or type one, and the
 *  next question grows from it. Only the path stays. An earlier question can
 *  be opened again; a new choice there replaces what came after it. It ends
 *  with a recommendation beside the tree, saved to the board as a group.
 *
 *  Boxes are laid out by hand from their measured sizes: `place` reads them
 *  once they are in the page and sets where each one stands, before paint.
 */
import './decide.css'

import { useReactFlow } from '@xyflow/react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'

import { freeSpot, jumpToNode, spark } from './actions'
import { api, type Tree, type TreeStep } from './api'
import { treeOps } from './decideBoard'
import { Icon } from './icons'
import { currentParent, useStore } from './store'
import { ulid } from './types'
import { useUI } from './ui'

type View = 'start' | 'tree' | 'done'
interface Place { x: number; y: number }
interface Geo { at: Record<string, Place>; edges: { d: string; c: string }[]; height: number; ready: boolean }
interface Cam { x: number; y: number; k: number }
/** a box once measured: its middle, top, width and height */
interface Box { cx: number; y: number; w: number; h: number }

const NOWHERE: Geo = { at: {}, edges: [], height: 0, ready: false }
const SHOWN = 6                       // unfinished trees on the first page
const TOP = 84
const MOST = 20                       // questions in one tree (decide.py MAX_STEPS)

/** The wait, drawn as what is being made: the next question growing its
 *  branches, or the recommendation being written line by line. */
function Growing({ what }: { what: 'next' | 'finish' }) {
  return (
    <>
      <div className="dt-think" role="status">{what === 'next' ? 'Thinking' : 'Putting it together'}</div>
      <svg className="dt-grow" viewBox="0 0 300 62" aria-hidden="true">
        {what === 'next'
          ? [24, 108, 192, 276].map((x, i) => (
            <g key={x} style={{ animationDelay: `${i * 0.16}s` }}>
              <path pathLength={1} d={`M150 0C150 26 ${x} 22 ${x} 48`} />
              <circle cx={x} cy={53} r={6} />
            </g>))
          : [216, 262, 150].map((w, i) => (
            <g key={w} className="line" style={{ animationDelay: `${i * 0.28}s` }}>
              <path pathLength={1} d={`M20 ${16 + i * 18}H${20 + w}`} />
            </g>))}
      </svg>
    </>
  )
}

export function Decide() {
  const boardId = useStore((s) => s.boardId)!
  const title = useStore((s) => s.board?.title ?? 'Board')
  const nodes = useStore((s) => s.nodes)
  const say = useStore((s) => s.say)
  const { screenToFlowPosition } = useReactFlow()

  const [view, setView] = useState<View>('start')
  const [tree, setTree] = useState<Tree | null>(null)
  const [trees, setTrees] = useState<Tree[]>([])
  const [busy, setBusy] = useState<'next' | 'finish' | null>(null)
  const [error, setError] = useState<{ say: string; what: 'next' | 'finish' } | null>(null)
  const [edit, setEdit] = useState(-1)
  const [goal, setGoal] = useState('')
  const [typed, setTyped] = useState('')
  const [lit, setLit] = useState(-1)
  const [sure, setSure] = useState<string | null>(null)     // the tree about to be deleted
  const [size, setSize] = useState({ w: window.innerWidth, sw: 0, sh: 0 })
  const [geo, setGeo] = useState<Geo>(NOWHERE)
  const [cam, setCam] = useState<Cam>({ x: 0, y: 0, k: 1 })
  const [glide, setGlide] = useState(false)

  const root = useRef<HTMLDivElement>(null)
  const stage = useRef<HTMLDivElement>(null)
  const boxes = useRef(new Map<string, HTMLElement>())
  /** the run the page is waiting for; anything else that arrives is late */
  const asking = useRef<string | null>(null)
  const saving = useRef<Promise<unknown>>(Promise.resolve())

  const phone = size.w < (view === 'done' ? 1000 : 700)
  const kept = useMemo(() => trees.filter((t) => !(t.group && nodes[t.group])).slice(0, SHOWN), [trees, nodes])

  // ---------------------------------------------------------- the server --
  const refresh = useCallback(() => {
    void saving.current.then(() => api.trees(boardId)).then(setTrees)
      .catch((e) => say(e.message, true))
  }, [boardId, say])
  useEffect(refresh, [refresh])
  const halt = useCallback(() => {
    if (asking.current) void api.stopTree(boardId, asking.current).catch(() => {})
    asking.current = null
  }, [boardId])
  useEffect(() => halt, [halt])

  /** show the tree and keep it, one save after another */
  const keep = (t: Tree) => {
    setTree(t)
    saving.current = saving.current.then(() => api.keepTree(boardId, t))
      .catch((e) => say(`This tree is not saved: ${e.message}`, true))
  }

  const stop = () => { halt(); setBusy(null); setError(null) }

  const ask = async (t: Tree, what: 'next' | 'finish') => {
    stop()
    const run = asking.current = ulid()
    setBusy(what)
    try {
      if (what === 'next') {
        const next = await api.nextQuestion(boardId, t.goal, t.steps, run)
        if (asking.current === run) keep({ ...t, next })
      } else {
        const result = await api.finishTree(boardId, t.goal, t.steps, run)
        if (asking.current === run) { keep({ ...t, result }); setView('done') }
      }
    } catch (e: any) {
      if (asking.current === run) setError({ say: e.message, what })
    }
    if (asking.current === run) { asking.current = null; setBusy(null) }
  }

  // --------------------------------------------------------- the choices --
  const begin = () => {
    const g = goal.trim()
    if (!g) return
    const t: Tree = { id: ulid(), goal: g, steps: [], next: null, result: null, group: null }
    setGoal(''); setTyped(''); setEdit(-1); setView('tree'); keep(t); void ask(t, 'next')
  }
  const open = (t: Tree) => {
    setTree(t); setTyped(''); setEdit(-1); setView(t.result ? 'done' : 'tree')
    if (!t.result && !t.next) void ask(t, t.steps.length >= MOST ? 'finish' : 'next')
  }
  const choose = (i: number, answer: string, own: boolean, dx: number) => {
    if (!tree || busy || !answer.trim()) return
    const from = i < tree.steps.length ? tree.steps[i] : tree.next
    if (!from) return
    setTyped(''); setEdit(-1)
    if (i < tree.steps.length && tree.steps[i].answer === answer.trim()) return      // the same choice: nothing to redo
    const step: TreeStep = { question: from.question, options: from.options, answer: answer.trim(), own, dx: Math.round(dx) }
    const t: Tree = { ...tree, steps: [...tree.steps.slice(0, i), step], next: null, result: null }
    keep(t); void ask(t, t.steps.length >= MOST ? 'finish' : 'next')
  }
  const more = () => {
    if (!tree) return
    setView('tree')
    if (!tree.next) void ask(tree, 'next')
  }
  const finish = () => { if (tree) { setEdit(-1); setTyped(''); if (tree.result) setView('done'); else void ask(tree, 'finish') } }
  const close = () => useUI.getState().set('deciding', false)
  const back = () => {
    if (view === 'start') { close(); return }
    stop(); setView('start'); setTree(null); setEdit(-1); setTyped(''); refresh()
  }
  const remove = (id: string) => {
    if (sure !== id) { setSure(id); return }
    setSure(null)
    void api.dropTree(boardId, id).then(refresh).catch((e) => say(e.message, true))
  }
  const save = () => {
    const s = useStore.getState()
    if (!tree) return
    const parent = currentParent(s.path)
    const mid = screenToFlowPosition({ x: window.innerWidth / 2 - 160, y: window.innerHeight / 2 - 75 })
    const { ops, group } = treeOps(tree, freeSpot([mid.x, mid.y], parent, [320, 150]), parent, (id) => !!s.nodes[id])
    s.run(ops)
    keep({ ...tree, group: group.id })
    close(); spark(group.id); jumpToNode(group.id)
  }

  // ------------------------------------------------------------ the keys --
  // the board behind listens on `window`: nothing pressed, pasted or dropped
  // here may reach it (as in Viewer.tsx)
  const onEsc = useRef(() => {})
  onEsc.current = () => { if (edit >= 0) setEdit(-1); else back() }
  useEffect(() => {
    const outside = (e: Event) => {
      if (root.current?.contains(e.target as Element)) return
      e.stopPropagation()
      if (e instanceof KeyboardEvent && e.type === 'keydown' && e.key === 'Escape') onEsc.current()
    }
    const kinds = ['keydown', 'keyup', 'copy', 'cut', 'paste']
    kinds.forEach((k) => window.addEventListener(k, outside, true))
    // and Tab stays on this page: what is behind cannot be reached until it closes
    const from = document.activeElement as HTMLElement | null
    const behind = [...(root.current?.parentElement?.children ?? [])]
      .filter((el): el is HTMLElement => el instanceof HTMLElement && el !== root.current && !el.inert)
    behind.forEach((el) => { el.inert = true })
    return () => {
      kinds.forEach((k) => window.removeEventListener(k, outside, true))
      behind.forEach((el) => { el.inert = false })
      if (from?.isConnected) from.focus({ preventScroll: true })
    }
  }, [])
  const hush = (e: React.SyntheticEvent) => e.stopPropagation()

  // ----------------------------------------------------------- the boxes --
  useLayoutEffect(() => {
    const el = stage.current
    if (!el) return
    const measure = () => setSize((s) => {
      const next = { w: window.innerWidth, sw: el.clientWidth, sh: view === 'done' && phone ? s.sh : el.clientHeight }
      return next.w === s.w && next.sw === s.sw && next.sh === s.sh ? s : next
    })
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    window.addEventListener('resize', measure)
    return () => { ro.disconnect(); window.removeEventListener('resize', measure) }
  }, [view, phone])

  const steps = tree?.steps ?? []
  const n = steps.length
  // a recommendation that failed leaves the question there to go on with
  const asked = view === 'tree' && !busy && error?.what !== 'next' ? tree?.next ?? null : null
  const optionKeys = (i: number) => (i < n ? steps[i].options : asked?.options ?? []).map((o) => `o${i}:${o}`)
  /** the answer given, as one of its question's boxes when that is open */
  const answerKey = (i: number) => (steps[i].own ? `a${i}` : `o${i}:${steps[i].answer}`)

  useLayoutEffect(() => {
    const W = size.sw, H = size.sh
    if (!W) return
    const at: Record<string, Place> = {}, edges: Geo['edges'] = []
    let x0 = Infinity, x1 = -Infinity
    const box = (key: string, cx: number, y: number): Box => {
      const el = boxes.current.get(key)
      const b = { cx, y, w: el?.offsetWidth ?? 0, h: el?.offsetHeight ?? 0 }
      at[key] = { x: cx - b.w / 2, y }
      x0 = Math.min(x0, cx - b.w / 2); x1 = Math.max(x1, cx + b.w / 2)
      return b
    }
    const link = (a: Box, b: Box, c = '') => {
      const y1 = a.y + a.h, m = (y1 + b.y) / 2
      edges.push({ c, d: `M${a.cx} ${y1}C${a.cx} ${m} ${b.cx} ${m} ${b.cx} ${b.y}` })
    }
    const width = (key: string) => boxes.current.get(key)?.offsetWidth ?? 0
    const mid = W / 2

    if (view === 'start') {
      const g = box('goal', mid, phone ? 96 : H * 0.2)
      const y0 = g.y + g.h + (phone ? 44 : 64)
      const cols = phone ? 1 : Math.max(1, Math.min(3, kept.length, Math.floor((W - 40) / 250)))
      let y = y0
      for (let r = 0; r < kept.length; r += cols) {
        const row = kept.slice(r, r + cols)
        let h = 0
        row.forEach((t, i) => {
          const b = box(`t${t.id}`, mid + (i - (row.length - 1) / 2) * 250, y)
          if (!phone && r === 0) link(g, b, 'off')
          h = Math.max(h, b.h)
        })
        y += h + 18
      }
      setGeo({ at, edges, height: y + 40, ready: true })
      setCam({ x: 0, y: 0, k: 1 })
      return
    }

    const done = view === 'done'
    let y = phone ? (done ? 28 : 76) : TOP
    let prev = box('root', mid, y), focus = prev, row = 0
    y += prev.h
    for (let i = 0; i < n + (asked ? 1 : 0); i++) {
      const isOpen = i === edit || i === n
      const past = edit >= 0 && i > edit
      if (past && i === n) break
      y += 36
      const q = box(`q${i}`, prev.cx, y)
      link(prev, q, past ? 'off' : 'on')
      y += q.h + (phone && isOpen ? 16 : 40)
      if (edit < 0 || i === edit) focus = q
      if (!isOpen) {
        const a = box(answerKey(i), q.cx + (phone ? 0 : steps[i].dx), y)
        link(q, a, past ? 'off' : 'on')
        prev = a; y += a.h
        if (edit < 0) focus = a
        continue
      }
      const keys = [...optionKeys(i), ...(i < n && steps[i].own ? [`a${i}`] : []), `own${i}`]
      const chosen = i < n ? answerKey(i) : ''
      if (phone) {
        const rail = y - 16 - q.h / 2
        let yy = y
        for (const k of keys) {
          const b = box(k, W / 2 + 14, yy)
          const m = yy + b.h / 2
          edges.push({ c: k === chosen ? 'on' : '',
            d: `M26 ${rail}H${Math.max(26, q.cx - q.w / 2)}M26 ${rail}V${m - 8}Q26 ${m} 34 ${m}H${b.cx - b.w / 2}` })
          yy += b.h + 10
        }
        y = yy - 10
        prev = i < n ? { cx: W / 2, y, w: 0, h: 0 } : prev
      } else {
        const widths = keys.map(width), total = widths.reduce((a, b) => a + b + 14, -14)
        let x = q.cx - total / 2, tall = 0
        keys.forEach((k, j) => {
          const b = box(k, x + widths[j] / 2, y)
          link(q, b, k === chosen ? 'on' : '')
          if (k === chosen) prev = b
          x += widths[j] + 14; tall = Math.max(tall, b.h)
        })
        y += tall; row = total
      }
      if (i === edit && n - 1 > i) {
        if (phone) { y += 12; y += box('warn', W / 2, y).h } else {
          at.warn = { x: q.cx + q.w / 2 + 16, y: q.y + 2 }
        }
      }
      const below = i !== n ? '' : error ? 'error' : asked?.enough ? 'offer' : ''
      if (below) { y += phone ? 18 : 28; y += box(below, phone ? W / 2 : q.cx, y).h }
    }
    if (view === 'tree' && !asked && (busy || error)) {
      y += 36
      const b = box(busy ? 'wait' : 'error', prev.cx, y)
      link(prev, b, 'on')
      y += b.h; focus = b
    }
    setGeo({ at, edges, height: y + (done ? 24 : 90), ready: true })
    if (phone) {
      setCam({ x: 0, y: 0, k: 1 })
      if (!done) requestAnimationFrame(() => stage.current?.scrollTo({ top: Math.max(0, focus.y - (edit >= 0 ? 150 : 190)) }))
      return
    }
    let k = 1
    if (done) {
      k = Math.min(1, (H - 130) / (y - TOP), (W - 60) / (x1 - x0))
      setCam({ x: W / 2 - ((x0 + x1) / 2) * k, y: Math.max(70, (H - (y - TOP) * k) / 2) - TOP * k, k })
    } else {
      k = Math.min(1, (W - 40) / Math.max(row, 1))
      setCam({ x: W / 2 - focus.cx * k, y: y * k < H - 80 ? 0 : Math.min(0, H * 0.42 - focus.y * k), k })
    }
    setGlide(true)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, tree, busy, error, edit, size, phone, kept, sure])

  // the keyboard starts at the first thing to answer, and is not lost when the
  // button just pressed is gone; once placed, as a hidden box takes no focus
  useEffect(() => {
    const el = root.current, now = document.activeElement
    if (!el || !geo.ready || (now !== el && el.contains(now))) return
    ;(el.querySelector<HTMLElement>('[data-first]') ?? el).focus({ preventScroll: true })
  }, [geo])

  // ------------------------------------------------------------- panning --
  /** bring a box into sight: on a phone the page scrolls, otherwise the view moves */
  const reveal = (el: HTMLElement | null | undefined) => {
    if (!el) return
    if (phone) { el.scrollIntoView({ block: 'center', behavior: 'smooth' }); return }
    const by = (lo: number, hi: number, min: number, max: number) => (lo < min ? min - lo : hi > max ? max - hi : 0)
    // from where the box stands in the tree, not where it is drawn: the view may still be moving
    setGlide(true)
    setCam((c) => {
      const x = c.x + el.offsetLeft * c.k, y = c.y + el.offsetTop * c.k
      return { ...c, x: c.x + by(x, x + el.offsetWidth * c.k, 20, size.sw - 20),
        y: c.y + by(y, y + el.offsetHeight * c.k, 70, size.sh - 20) }
    })
  }
  const drag = useRef<{ id: number; x: number; y: number; cam: Cam } | null>(null)
  const pan = phone ? {} : {
    onWheel: (e: React.WheelEvent) => { setGlide(false); setCam((c) => ({ ...c, x: c.x - e.deltaX, y: c.y - e.deltaY })) },
    onPointerDown: (e: React.PointerEvent) => {
      if (e.button !== 0 || (e.target as Element).closest('.dt-n, .dt-top')) return
      drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, cam }
      e.currentTarget.setPointerCapture(e.pointerId); setGlide(false)
    },
    onPointerMove: (e: React.PointerEvent) => {
      const d = drag.current
      if (d && d.id === e.pointerId) setCam({ ...d.cam, x: d.cam.x + e.clientX - d.x, y: d.cam.y + e.clientY - d.y })
    },
    onPointerUp: () => { drag.current = null },
    onPointerCancel: () => { drag.current = null },
  }

  // ------------------------------------------------------------- drawing --
  const put = (key: string) => ({
    ref: (el: HTMLElement | null) => { if (el) boxes.current.set(key, el); else boxes.current.delete(key) },
    style: geo.at[key] ? { left: geo.at[key].x, top: geo.at[key].y } : { left: 0, top: 0, visibility: 'hidden' as const },
  })
  const middle = (key: string) => (geo.at[key]?.x ?? 0) + (boxes.current.get(key)?.offsetWidth ?? 0) / 2

  const drawn: ReactNode[] = []
  if (view === 'start') {
    drawn.push(
      <form key="goal" {...put('goal')} className="dt-n dt-goal" onSubmit={(e) => { e.preventDefault(); begin() }}>
        <input data-first value={goal} maxLength={200} onChange={(e) => setGoal(e.target.value)}
          placeholder="What do you want to decide?" aria-label="What do you want to decide?" />
        <button className="dt-btn go ic" aria-label="Start"><Icon name="arrow" /></button>
      </form>,
      ...kept.map((t) => {
        const right = (t.steps[t.steps.length - 1]?.dx ?? 0) > 0
        const cx = right ? 140 : 60
        return (
          <div key={t.id} {...put(`t${t.id}`)} className="dt-n dt-saved" onMouseLeave={() => setSure(null)}>
            <button onClick={() => open(t)}>
              <svg className="t" viewBox="0 0 200 62" aria-hidden="true">
                <path d={`M100 14V26M100 26C100 34 ${cx} 30 ${cx} 38`} />
                <rect className="r" x="76" y="3" width="48" height="12" rx="4" />
                <rect x="70" y="22" width="60" height="9" rx="3" />
                <rect className="p" x={cx - 24} y="38" width="48" height="12" rx="4" />
              </svg>
              <b>{t.goal}</b>
              <span>{t.result ? 'Ready to save' : t.steps.length === 0 ? 'No choices yet'
                : `${t.steps.length} choice${t.steps.length === 1 ? '' : 's'} so far`}</span>
            </button>
            <button className={`dt-btn dt-del ${sure === t.id ? 'sure' : 'ic'}`} aria-label={`Delete ${t.goal}`}
              onBlur={() => setSure(null)} onClick={() => remove(t.id)}>
              {sure === t.id ? 'Delete' : <Icon name="trash" size={14} />}
            </button>
          </div>
        )
      }))
  } else if (tree) {
    drawn.push(<div key="root" {...put('root')} className="dt-n dt-root">{tree.goal}</div>)
    for (let i = 0; i < n + (asked ? 1 : 0); i++) {
      const isOpen = i === edit || i === n
      const past = edit >= 0 && i > edit
      if (past && i === n) break
      const s = steps[i]
      const dim = past ? ' dimmed' : ''
      drawn.push(i < n
        ? <button key={`q${i}`} {...put(`q${i}`)} className={`dt-n dt-q${dim}`} disabled={view === 'done' || !!busy}
            aria-expanded={isOpen} onClick={() => { setTyped(''); setEdit(edit === i ? -1 : i) }}>{s.question}</button>
        : <div key={`q${i}`} {...put(`q${i}`)} className="dt-n dt-q" aria-live="polite">{asked!.question}</div>)
      const given = i < n && (
        <div key={answerKey(i)} {...put(answerKey(i))}
          className={`dt-n dt-o picked${dim}${isOpen && phone ? ' stack' : ''}${lit === i ? ' lit' : ''}`}>
          {s.own && <Icon name="pen" size={14} />}{s.answer}
        </div>)
      if (!isOpen) { drawn.push(given); continue }
      const options = i < n ? s.options : asked!.options
      options.forEach((o, j) => drawn.push(
        <button key={`o${i}:${o}`} {...put(`o${i}:${o}`)} data-first={j === 0 || undefined}
          className={`dt-n dt-o${i < n && !s.own && s.answer === o ? ' picked' : ''}${phone ? ' stack' : ''}`}
          onClick={() => choose(i, o, false, middle(`o${i}:${o}`) - middle(`q${i}`))}>{o}</button>))
      if (i < n && s.own) drawn.push(given)
      drawn.push(
        <form key={`own${i}`} {...put(`own${i}`)} className={`dt-n dt-o dt-own${phone ? ' stack' : ''}`}
          onSubmit={(e) => { e.preventDefault(); choose(i, typed, true, middle(`own${i}`) - middle(`q${i}`)) }}>
          <Icon name="pen" size={14} />
          <input value={typed} maxLength={300} onChange={(e) => setTyped(e.target.value)}
            placeholder="Type your own" aria-label="Type your own" />
          <button className="dt-btn ic" aria-label="Use this answer"><Icon name="arrow" /></button>
        </form>)
      if (i === edit && n - 1 > i) {
        drawn.push(<div key="warn" {...put('warn')} className="dt-n dt-note warn">
          <Icon name="warning" /> A new choice replaces the {n - 1 - i === 1 ? 'step' : n - 1 - i} below</div>)
      }
      if (i === n && asked?.enough && !error) {
        drawn.push(<div key="offer" {...put('offer')} className="dt-n dt-note">
          Enough to recommend <button className="dt-btn go" onClick={finish}>See it</button></div>)
      }
    }
    if (view === 'tree' && busy) {
      drawn.push(<div key="wait" {...put('wait')} className="dt-n dt-wait"><Growing what={busy} /></div>)
    } else if (view === 'tree' && error) {
      drawn.push(<div key="error" {...put('error')} className="dt-n dt-note err" role="alert">
        <Icon name="warning" /> {error.say}
        <button className="dt-btn go" onClick={() => void ask(tree, error.what)}>Try again</button></div>)
    }
  }

  const r = view === 'done' ? tree?.result : null
  const hinge = r?.hinge && steps[r.hinge.step - 1] ? r.hinge : null
  const tick = (i: number) => {
    if (!tree || !r) return
    keep({ ...tree, result: { ...r, ticked: r.ticked.includes(i) ? r.ticked.filter((x) => x !== i) : [...r.ticked, i] } })
  }

  return (
    <div ref={root} tabIndex={-1} role="dialog" aria-modal="true" aria-label="Make a decision"
      className={`decide${phone ? ' phone' : ''}${view === 'done' ? ' done' : ''}`}
      onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Escape') onEsc.current() }}
      onKeyUp={hush} onPaste={hush} onCopy={hush} onCut={hush}
      onDragOver={(e) => { e.preventDefault(); e.stopPropagation() }} onDrop={(e) => { e.preventDefault(); e.stopPropagation() }}>
      <div ref={stage} className="dt-stage" {...pan}
        onFocus={(e) => { if (!phone && e.target.matches(':focus-visible')) reveal(e.target.closest<HTMLElement>('.dt-n')) }}
        style={phone && view === 'done' ? { height: geo.height } : undefined}>
        <div className="dt-top">
          <div className="dt-bar">
            <button className="dt-btn ic" aria-label={view === 'start' ? 'Back to the board' : 'Back to your decisions'}
              onClick={back}><Icon name="back" /></button>
            <span className="dt-crumb">{title}</span>
          </div>
          {view === 'tree' && (
            <div className="dt-bar">
              <button className="dt-btn fin" disabled={n < 2 || !!busy} onClick={finish}>Finish</button>
            </div>)}
        </div>
        <div className={`dt-world${glide ? ' glide' : ''}`}
          style={{ transform: phone ? 'none' : `translate(${cam.x}px,${cam.y}px) scale(${cam.k})`,
            ...(phone ? { width: size.sw, height: geo.height } : {}) }}>
          <svg className="dt-edges" aria-hidden="true">
            {geo.edges.map((e, i) => <path key={i} className={e.c} d={e.d} />)}
          </svg>
          {drawn}
        </div>
      </div>
      {tree && r && (
        <aside className="dt-side">
          <div className="dt-scroll">
            <h1>{r.title}</h1>
            <p className="rec">{r.recommendation}</p>
            {r.summary && <><h2>Summary</h2><p>{r.summary}</p></>}
            {r.because.length > 0 && <h2>Because you chose</h2>}
            {r.because.map((b) => steps[b.step - 1] && (
              <button key={b.step} className="dt-why" onMouseEnter={() => setLit(b.step - 1)} onMouseLeave={() => setLit(-1)}
                onFocus={() => setLit(b.step - 1)} onBlur={() => setLit(-1)}
                onClick={() => reveal(boxes.current.get(answerKey(b.step - 1)))}>
                <b>{steps[b.step - 1].answer}</b>{b.why}
              </button>))}
            {(hinge || r.risk) && <h2>What would change this</h2>}
            {hinge && (
              <button className="dt-why" onMouseEnter={() => setLit(hinge.step - 1)} onMouseLeave={() => setLit(-1)}
                onFocus={() => setLit(hinge.step - 1)} onBlur={() => setLit(-1)}
                onClick={() => reveal(boxes.current.get(answerKey(hinge.step - 1)))}>
                <b>{hinge.if}</b>instead of “{steps[hinge.step - 1].answer}”: {hinge.then}
              </button>)}
            {r.risk && <div className="dt-why plain"><b>What could go wrong</b>{r.risk}</div>}
            <h2>First steps</h2>
            {r.first_steps.map((s, i) => (
              <label key={i} className="dt-do">
                <input type="checkbox" checked={r.ticked.includes(i)} onChange={() => tick(i)} />{s}
              </label>))}
            {r.cards.some((c) => nodes[c.id]) && <h2>From your cards</h2>}
            {r.cards.filter((c) => nodes[c.id]).map((c) => (
              <button key={c.id} className="dt-why" onClick={() => { close(); jumpToNode(c.id) }}>
                <b>{nodes[c.id].title || 'Untitled'}</b></button>))}
            {!r.cards.length && <p className="care">From general knowledge, not from your cards.</p>}
            {r.care && <p className="care">{r.care}</p>}
          </div>
          <div className="dt-foot">
            {n < MOST && <button className="dt-btn" onClick={more}>Keep going</button>}
            <button className="dt-btn go" onClick={save}>Save to board</button>
          </div>
        </aside>
      )}
    </div>
  )
}
