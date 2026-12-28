/** The Decisions page (DESIGN.md 96-98), in a window of its own.
 *
 *  Every decision is in the list. From a goal, one question at a time: pick an
 *  answer or type one, and the next question grows from it. Another answer to
 *  an earlier question starts a second path and keeps the first ("What if");
 *  with both finished they are set side by side. It ends with a recommendation
 *  beside the tree, saved to its board as a group.
 *
 *  Boxes are laid out by hand from their measured sizes: the layout reads them
 *  once they are in the page and sets where each one stands, before paint.
 */
import './decide.css'

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'

import { jumpToNode, spark } from './actions'
import { api, type Tree, type TreeStep } from './api'
import { treeOps } from './decideBoard'
import { MOST, alike, answered, bothDone, compared, comparing, replaces, status, swap } from './decidePaths'
import { Icon } from './icons'
import { tellWindows, useStore } from './store'
import { applyTheme } from './theme'
import { ulid, type BoardMeta } from './types'

type View = 'start' | 'tree' | 'done'
type What = 'next' | 'finish' | 'compare'
interface Place { x: number; y: number }
interface Geo { at: Record<string, Place>; edges: { d: string; c: string }[]; height: number; ready: boolean }
interface Cam { x: number; y: number; k: number }
/** a box once measured: its middle, top, width and height */
interface Box { cx: number; y: number; w: number; h: number }

const NOWHERE: Geo = { at: {}, edges: [], height: 0, ready: false }
const TOP = 34
const LAST_BOARD = 'mb_decide_board'
const WAIT: Record<What, string> = { next: 'Thinking', finish: 'Putting it together', compare: 'Comparing' }

/** The wait, drawn as what is being made: the next question growing its
 *  branches, or lines being written. */
function Growing({ what }: { what: What }) {
  return (
    <>
      <div className="dt-think" role="status">{WAIT[what]}</div>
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

/** open a tree's board in this window, at one of its cards; Back returns here */
async function showOnBoard(board: string, card: string) {
  await useStore.getState().open(board)
  const s = useStore.getState()
  if (s.boardId !== board) return
  if (s.nodes[card]) jumpToNode(card)
  else s.say('That card is no longer on the board', true)
}

export function Decide({ board: asked_for }: { board: string }) {
  const say = useStore((s) => s.say)

  const [boards, setBoards] = useState<BoardMeta[] | null>(null)
  const [from, setFrom] = useState(asked_for)               // the board a new decision draws on
  const [view, setView] = useState<View>('start')
  const [tree, setTree] = useState<Tree | null>(null)
  const [trees, setTrees] = useState<Tree[]>([])
  const [busy, setBusy] = useState<What | null>(null)
  const [error, setError] = useState<{ say: string; what: What } | null>(null)
  const [edit, setEdit] = useState(-1)
  const [goal, setGoal] = useState('')
  const [typed, setTyped] = useState('')
  const [lit, setLit] = useState(-1)
  const [sure, setSure] = useState<string | null>(null)     // the tree about to be deleted
  const [drawer, setDrawer] = useState(false)               // the list, where it has no room
  const [size, setSize] = useState({ w: window.innerWidth, sw: 0, sh: 0 })
  const [geo, setGeo] = useState<Geo>(NOWHERE)
  const [cam, setCam] = useState<Cam>({ x: 0, y: 0, k: 1 })
  const [glide, setGlide] = useState(false)

  const root = useRef<HTMLDivElement>(null)
  const stage = useRef<HTMLDivElement>(null)
  const boxes = useRef(new Map<string, HTMLElement>())
  /** the tree as it stands now, for what comes back from the server later */
  const now = useRef<Tree | null>(null)
  now.current = tree
  /** the run the page is waiting for; anything else that arrives is late */
  const asking = useRef<{ run: string; board: string } | null>(null)
  const saving = useRef<Promise<unknown>>(Promise.resolve())
  /** when each decision was last saved, as this window knows it */
  const stamps = useRef(new Map<string, string>())
  const boarding = useRef(false)

  const narrow = size.w <= 1100
  const phone = size.w <= 700

  // ---------------------------------------------------------- the server --
  const show = useCallback((t: Tree) => {
    setTree(t); setTyped(''); setEdit(-1); setLit(-1); setView(t.result ? 'done' : 'tree')
  }, [])
  /** read every decision again; the one open too, if another window changed it */
  const refresh = useCallback(async () => {
    const before = saving.current
    await before
    try {
      const list = await api.trees()
      if (saving.current !== before) return                  // saved meanwhile: the list here is newer
      const open = now.current, there = list.find((t) => t.id === open?.id)
      if (open && !asking.current && there?.updated !== stamps.current.get(open.id)) {
        if (there) show(there)
        else { setTree(null); setView('start') }
      }
      stamps.current = new Map(list.map((t) => [t.id, t.updated ?? '']))
      setTrees(list)
    } catch (e: any) { say(e.message, true) }
  }, [say, show])
  useEffect(() => {
    void refresh()
    const back = () => void refresh()
    window.addEventListener('focus', back)
    return () => window.removeEventListener('focus', back)
  }, [refresh])
  useEffect(() => {
    const was = document.title
    document.title = 'Decisions - Mindboard'
    return () => { document.title = was }
  }, [])
  // the look of the board it was opened from, or of the first page; and the
  // board used last, unless it was opened from one
  useEffect(() => {
    let live = true
    void Promise.all([api.listBoards(), api.home()]).then(([list, home]) => {
      if (!live) return
      const here = list.find((b) => b.id === asked_for)
      applyTheme(here ? here.settings : { theme: home.look.theme })
      let last = ''
      try { last = localStorage.getItem(LAST_BOARD) ?? '' } catch { /* private mode */ }
      const newest = [...list].sort((a, b) => b.updated_at.localeCompare(a.updated_at))[0]
      setFrom((here ?? list.find((b) => b.id === last) ?? newest)?.id ?? '')
      setBoards(list)
    }).catch((e) => say(e.message, true))
    return () => { live = false }
  }, [asked_for, say])

  const halt = useCallback(() => {
    const a = asking.current
    if (a) void api.stopTree(a.board, a.run).catch(() => {})
    asking.current = null
  }, [])
  useEffect(() => halt, [halt])

  /** show the tree and keep it, one save after another */
  const keep = (t: Tree) => {
    setTree(t)
    setTrees((l) => [t, ...l.filter((x) => x.id !== t.id)])
    saving.current = saving.current.then(() => store(t))
      .catch((e) => {
        say(`This decision is not saved: ${e.message}`, true)
        if (e.message.includes('another window')) { stop(); void refresh() }
      })
  }
  const store = (t: Tree) => api.keepTree(t.board, { ...t, updated: stamps.current.get(t.id) })
    .then((r) => { stamps.current.set(t.id, r.updated ?? '') })

  const stop = () => { halt(); setBusy(null); setError(null) }

  const ask = async (t: Tree, what: What) => {
    stop()
    const run = ulid()
    asking.current = { run, board: t.board }
    const mine = () => asking.current?.run === run
    setBusy(what)
    let then: Tree | null = null
    try {
      if (what === 'next') {
        const next = await api.nextQuestion(t.board, t.goal, t.steps, run)
        if (mine()) keep({ ...t, next })
      } else if (what === 'finish') {
        const result = await api.finishTree(t.board, t.goal, t.steps, run)
        if (mine()) {
          const done = { ...t, result }
          keep(done); setView('done')
          if (comparing(done)) then = done
        }
      } else {
        const { a, b } = compared(t)!
        const compare = await api.compareTree(t.board, t.goal, t.steps.slice(0, t.other!.at + 1), a, b, run)
        if (mine() && now.current) keep({ ...now.current, compare })     // the other path may be followed by now
      }
    } catch (e: any) {
      if (mine()) setError({ say: e.message, what })
    }
    if (mine()) { asking.current = null; setBusy(null) }
    if (then) void ask(then, 'compare')
  }

  // --------------------------------------------------------- the choices --
  /** the next thing this tree needs from the model, if anything */
  const carryOn = (t: Tree) => {
    if (comparing(t)) { if (!t.compare) void ask(t, 'compare') }
    else if (!t.result && !t.next) void ask(t, t.steps.length >= MOST ? 'finish' : 'next')
  }
  const begin = () => {
    const g = goal.trim()
    if (!g || !from) return
    try { localStorage.setItem(LAST_BOARD, from) } catch { /* private mode */ }
    const t: Tree = { id: ulid(), board: from, goal: g, steps: [], next: null, result: null, group: null,
      other: null, compare: null, chosen: false, saved: false, board_title: boards?.find((b) => b.id === from)?.title }
    setGoal(''); show(t); keep(t); carryOn(t)
  }
  const open = (t: Tree) => {
    if (busy && edit < 0 && tree?.id === t.id) { setDrawer(false); return }   // it is being worked on
    stop(); setSure(null); setDrawer(false); show(t); carryOn(t)
  }
  const fresh = () => { stop(); setDrawer(false); setView('start'); setTree(null); setEdit(-1); setTyped(''); void refresh() }
  const choose = (i: number, said: string, typedIn: boolean, dx: number) => {
    if (!tree || busy || !said.trim()) return
    const asks = i < tree.steps.length ? tree.steps[i] : tree.next
    if (!asks) return
    if (i < tree.steps.length && alike(tree.steps[i].answer, said)) { closeEdit(); return }   // the same choice
    const offered = asks.options.find((o) => alike(o, said))     // typed, though it was there to pick
    const answer = offered ?? said.trim().replace(/\s+/g, ' '), own = typedIn && !offered
    const step: TreeStep = { question: asks.question, options: asks.options, answer, own, dx: Math.round(dx) }
    const t = { ...answered(tree, i, step) }
    show(t); keep(t); carryOn(t)
  }
  /** go to the path beside this one, where it was left */
  const cross = () => {
    if (!tree?.other || busy === 'finish' || busy === 'next') return
    // what is on the board is the path that was chosen, not this one
    const t = { ...swap(tree), ...(tree.chosen ? { group: null, saved: false } : {}) }
    show(t); keep(t)
    if (busy !== 'compare') carryOn(t)
  }
  const settle = (left: boolean) => {
    if (!tree?.other) return
    stop()
    const t = { ...(tree.other.left === left ? swap(tree) : tree), chosen: true, group: null, saved: false }
    show(t); keep(t)
  }
  const again = () => { if (tree) { const t = { ...tree, chosen: false, group: null, saved: false }; show(t); keep(t); carryOn(t) } }
  const startEdit = (i: number) => { stop(); setTyped(''); setLit(-1); setEdit(i); setView('tree') }
  const closeEdit = () => { setEdit(-1); setTyped(''); if (tree) { setView(tree.result ? 'done' : 'tree'); carryOn(tree) } }
  const more = () => {
    if (!tree) return
    setView('tree')
    if (!tree.next) void ask(tree, 'next')
  }
  const finish = () => { if (tree) { setEdit(-1); setTyped(''); if (tree.result) setView('done'); else void ask(tree, 'finish') } }
  const remove = (t: Tree) => {
    if (sure !== t.id) { setSure(t.id); return }
    setSure(null)
    saving.current = saving.current.then(() => api.dropTree(t.board, t.id)).catch((e) => say(e.message, true))
    setTrees((l) => l.filter((x) => x.id !== t.id))
    if (tree?.id === t.id) fresh()
    else void refresh()
  }
  const save = async () => {
    if (!tree || boarding.current) return
    boarding.current = true                                  // a second press would save it twice
    const t = tree
    stop()
    await saving.current
    await useStore.getState().open(t.board)                 // this window becomes the board; Back returns here
    const s = useStore.getState()
    boarding.current = false
    if (s.boardId !== t.board) return
    const top = Object.values(s.nodes).filter((x) => !x.parent)
    const at: [number, number] = top.length
      ? [Math.max(...top.map((x) => x.pos[0] + (x.size[0] || 320))) + 80, Math.min(...top.map((x) => x.pos[1]))] : [0, 0]
    const { ops, group } = treeOps(t, at, null, (id) => !!s.nodes[id])
    s.run(ops)
    spark(group.id); jumpToNode(group.id)
    void store({ ...t, group: group.id }).catch((e) => say(e.message, true))
    void tellWindows(t.board)
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      if (drawer) setDrawer(false)
      else if (sure) setSure(null)
      else if (edit >= 0) closeEdit()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  // ----------------------------------------------------------- the boxes --
  useLayoutEffect(() => {
    const el = stage.current
    if (!el) return
    const measure = () => setSize((s) => {
      const w = window.innerWidth
      const next = { w, sw: el.clientWidth, sh: view === 'done' && w <= 700 ? s.sh : el.clientHeight }
      return next.w === s.w && next.sw === s.sw && next.sh === s.sh ? s : next
    })
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    window.addEventListener('resize', measure)
    return () => { ro.disconnect(); window.removeEventListener('resize', measure) }
  }, [view])

  const steps = tree?.steps ?? []
  const n = steps.length
  const other = tree?.other ?? null
  // a recommendation that failed leaves the question there to go on with
  const asked = view === 'tree' && edit < 0 && !busy && error?.what !== 'next' ? tree?.next ?? null : null
  const last = edit >= 0 ? edit : asked ? n : n - 1            // the last question drawn on this path
  const waiting = view === 'tree' && edit < 0 && busy ? busy : null
  const failed = view === 'tree' && edit < 0 && error && !busy ? error : null
  /** both paths drawn whole: not on a phone while a question fills its width, nor while one is opened again */
  const both = !!other && edit < 0
  const whole = both && !(phone && (asked || failed))
  const col = phone ? Math.floor((size.sw - 30) / 2) : size.sw && size.sw < 620 ? 190 : 250
  const gap = phone ? 10 : col < 250 ? 18 : 44
  /** the answer given, as one of its question's boxes when that is open */
  const answerKey = (i: number) => (steps[i].own ? `a${i}` : `o${i}:${steps[i].answer}`)
  const otherAnswer = other?.steps[other.at]
  const otherKey = (i: number) => (otherAnswer!.own ? `ka${i}` : `o${i}:${otherAnswer!.answer}`)
  /** the boxes of a question that is open: its answers, any typed before, and the place to type */
  const openKeys = (i: number) => [
    ...(i < n ? steps[i].options : asked?.options ?? []).map((o) => `o${i}:${o}`),
    ...(i < n && steps[i].own ? [`a${i}`] : []),
    ...(edit >= 0 && other?.at === i && otherAnswer!.own ? [`ka${i}`] : []), `own${i}`]
  const hint = edit >= 0 && tree ? replaces(tree, edit) : ''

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
    // blue lines last, over the grey ones
    const draw = (height: number) => setGeo({ at, height, ready: true, edges: edges.sort((a, b) => +(a.c === 'on') - +(b.c === 'on')) })
    const mid = W / 2, top = phone ? 82 : TOP

    if (view === 'start' || !tree) {
      let y = top
      for (const key of ['goal', 'from', 'saved']) {
        if (boxes.current.has(key)) y += box(key, mid, y).h + 24
      }
      draw(y + 20)
      setCam({ x: 0, y: 0, k: 1 })
      return
    }

    const done = view === 'done'
    let y = phone && done ? 28 : top
    let prev = box('root', mid, y), focus = prev, row = 0
    let split: Box | null = null, bottom = 0, a0 = Infinity, a1 = -Infinity
    const seen = (b: Box) => { a0 = Math.min(a0, b.cx - b.w / 2); a1 = Math.max(a1, b.cx + b.w / 2) }
    const side = other?.left ? 1 : -1                          // the side this path stands on
    y += prev.h
    for (let i = 0; i <= last; i++) {
      const isOpen = i === edit || i === n
      y += phone ? 20 : 24
      const q = box(`q${i}`, isOpen && phone ? mid : prev.cx, y)
      link(prev, q, 'on')
      if (split) seen(q)
      y += q.h + (phone ? 16 : isOpen ? 36 : 24)
      if (edit < 0 || i === edit) focus = q
      if (!isOpen) {
        const parts = both && i === other!.at
        const cx = parts ? q.cx + side * (col + gap) / 2 : both && i > other!.at ? q.cx : q.cx + (phone ? 0 : steps[i].dx)
        const a = box(answerKey(i), cx, y)
        link(q, a, 'on')
        if (parts) split = q
        if (split) seen(a)
        prev = a; y += a.h
        if (edit < 0) focus = a
        continue
      }
      const keys = openKeys(i)
      const chosen = i < n ? answerKey(i) : ''
      const ends: Record<string, string> = {}
      if (i === edit && !phone) {
        if (boxes.current.has('end')) ends[chosen] = 'end'
        if (boxes.current.has('kend')) ends[otherKey(i)] = 'kend'
      }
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
      } else {
        const widths = keys.map((k) => Math.max(width(k), ends[k] ? width(ends[k]) : 0))
        const total = widths.reduce((a, b) => a + b + 14, -14)
        let x = q.cx - total / 2, tall = 0
        keys.forEach((k, j) => {
          const b = box(k, x + widths[j] / 2, y)
          if (split) seen(b)
          link(q, b, k === chosen ? 'on' : '')
          let h = b.h
          if (ends[k]) { const e = box(ends[k], b.cx, y + b.h + 24); link(b, e); h += 24 + e.h }
          x += widths[j] + 14; tall = Math.max(tall, h)
        })
        y += tall; row = total
      }
      const below = i === edit ? (hint ? 'warn' : '') : failed ? 'error' : asked?.enough ? 'offer' : ''
      if (below) { y += phone ? 18 : 28; y += box(below, q.cx, y).h }
    }
    if (waiting || (failed && !asked)) {
      y += 24
      const b = box(waiting ? 'wait' : 'error', phone && failed ? mid : prev.cx, y)
      link(prev, b, 'on')
      if (split) seen(b)
      y += b.h; focus = b
    }
    if (whole && boxes.current.has('end')) {
      y += 24
      const e = box('end', prev.cx, y)
      link(prev, e, 'on'); seen(e); y += e.h
    }
    if (split && other) {
      // the path kept: beside this one, moved out as far as this one is wide
      const from_ = split as Box
      const cx = side > 0 ? Math.min(from_.cx - (col + gap) / 2, phone ? Infinity : a0 - gap - col / 2)
        : Math.max(from_.cx + (col + gap) / 2, phone ? -Infinity : a1 + gap + col / 2)
      let ky = from_.y + from_.h + (phone ? 16 : 24)
      let p = box(`ka${other.at}`, cx, ky)
      link(from_, p); ky += p.h
      if (whole) {
        for (const key of [...other.steps.slice(other.at + 1).flatMap((_, j) => [`kq${other.at + 1 + j}`, `ka${other.at + 1 + j}`]), 'kend']) {
          if (!boxes.current.has(key)) continue
          ky += phone ? 18 : 24
          const b = box(key, cx, ky)
          link(p, b); p = b; ky += b.h
        }
      }
      bottom = ky
    }
    const deep = Math.max(y, bottom)
    draw(deep + (done ? 24 : 90))
    if (phone) {
      setCam({ x: 0, y: 0, k: 1 })
      if (!done) requestAnimationFrame(() => stage.current?.scrollTo({ top: Math.max(0, focus.y - (edit >= 0 ? 150 : 190)) }))
      return
    }
    let k = 1
    if (done) {
      k = Math.min(1, (H - 60) / (deep - top), (W - 40) / (x1 - x0))
      setCam({ x: W / 2 - ((x0 + x1) / 2) * k, y: TOP - top * k, k })
    } else {
      k = Math.min(1, (W - 40) / Math.max(row, 1))
      // both paths in sight when there is room for them, else the question being answered
      const fits = split && (x1 - x0) * k <= W - 40
      setCam({ x: W / 2 - (fits ? (x0 + x1) / 2 : focus.cx) * k, y: y * k < H - 80 ? 0 : Math.min(0, H * 0.42 - focus.y * k), k })
    }
    setGlide(true)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, tree, busy, error, edit, size, phone, trees.length, boards])

  // the keyboard starts at the first thing to answer, and is not lost when the
  // button just pressed is gone; once placed, as a hidden box takes no focus
  useEffect(() => {
    const el = root.current, at = document.activeElement
    if (!el || !geo.ready || (at && at !== el && at !== document.body)) return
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
        y: c.y + by(y, y + el.offsetHeight * c.k, 20, size.sh - 20) }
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
  /** a decision in the list: its name, how far it is, and a way to delete it */
  const item = (t: Tree) => (
    <div key={t.id} className={`dt-item${tree?.id === t.id ? ' on' : ''}`} onMouseLeave={() => setSure(null)}>
      <button className="name" aria-current={tree?.id === t.id || undefined} onClick={() => open(t)}>
        <b>{t.goal}</b><span>{status(t)}</span>
      </button>
      <button className={`dt-btn dt-del ${sure === t.id ? 'sure' : 'ic'}`} aria-label={`Delete ${t.goal}`}
        onBlur={() => setSure(null)} onClick={() => remove(t)}>
        {sure === t.id ? 'Delete' : <Icon name="trash" size={14} />}
      </button>
    </div>)

  const drawn: ReactNode[] = []
  if (view === 'start' || !tree) {
    if (boards && !boards.length) {
      drawn.push(<div key="goal" {...put('goal')} className="dt-n dt-note">
        A decision uses the cards of a board
        <button data-first className="dt-btn go" onClick={() => { location.hash = '#/boards' }}>Make a board</button></div>)
    } else {
      drawn.push(
        <form key="goal" {...put('goal')} className="dt-n dt-goal" onSubmit={(e) => { e.preventDefault(); begin() }}>
          <input data-first value={goal} maxLength={200} onChange={(e) => setGoal(e.target.value)}
            placeholder="What do you want to decide?" aria-label="What do you want to decide?" />
          <button className="dt-btn go ic" aria-label="Start"><Icon name="arrow" /></button>
        </form>)
      if (boards) {
        drawn.push(<label key="from" {...put('from')} className="dt-n dt-from">Use my cards from
          <span className="dt-pick"><Icon name="grid" size={14} />
            <select value={from} onChange={(e) => setFrom(e.target.value)}>
              {boards.map((b) => <option key={b.id} value={b.id}>{b.title}</option>)}
            </select><Icon name="chevron" size={14} /></span></label>)
      }
    }
    if (narrow && trees.length) drawn.push(<div key="saved" {...put('saved')} className="dt-n dt-starts">{trees.slice(0, 6).map(item)}</div>)
  } else {
    const slim = (i: number) => (whole && other && i > other.at ? ' slim' : '')
    drawn.push(<div key="root" {...put('root')} className="dt-n dt-root">{tree.goal}</div>)
    for (let i = 0; i <= last; i++) {
      const isOpen = i === edit || i === n
      const s = steps[i]
      drawn.push(i < n
        ? <button key={`q${i}`} {...put(`q${i}`)} className={`dt-n dt-q${slim(i)}`} disabled={!!busy && busy !== 'compare'}
            aria-expanded={isOpen} title="What if I answer differently?" onClick={() => (edit === i ? closeEdit() : startEdit(i))}>
            <span>{s.question}</span><Icon name="fork" size={14} /></button>
        : <div key={`q${i}`} {...put(`q${i}`)} className={`dt-n dt-q${slim(i)}`} aria-live="polite">{asked!.question}</div>)
      const given = i < n && (
        <div key={answerKey(i)} {...put(answerKey(i))}
          className={`dt-n dt-o picked${slim(i)}${isOpen && phone ? ' stack' : ''}${lit === i ? ' lit' : ''}`}>
          {s.own && <Icon name="pen" size={14} />}{s.answer}
        </div>)
      if (!isOpen) { drawn.push(given); continue }
      const options = i < n ? s.options : asked!.options
      options.forEach((o, j) => drawn.push(
        <button key={`o${i}:${o}`} {...put(`o${i}:${o}`)} data-first={j === 0 || undefined}
          className={`dt-n dt-o${i < n && !s.own && s.answer === o ? ' picked' : ''}${phone ? ' stack' : ''}`}
          onClick={() => choose(i, o, false, middle(`o${i}:${o}`) - middle(`q${i}`))}>{o}</button>))
      if (i < n && s.own) drawn.push(given)
      if (i === edit && other?.at === i && otherAnswer!.own) {
        drawn.push(<button key={`ka${i}`} {...put(`ka${i}`)} className={`dt-n dt-o${phone ? ' stack' : ''}`} onClick={cross}>
          <Icon name="pen" size={14} />{otherAnswer!.answer}</button>)
      }
      drawn.push(
        <form key={`own${i}`} {...put(`own${i}`)} className={`dt-n dt-o dt-own${phone ? ' stack' : ''}`}
          onSubmit={(e) => { e.preventDefault(); choose(i, typed, true, middle(`own${i}`) - middle(`q${i}`)) }}>
          <Icon name="pen" size={14} />
          <input value={typed} maxLength={300} onChange={(e) => setTyped(e.target.value)}
            placeholder="Type your own" aria-label="Type your own" />
          <button className="dt-btn ic" aria-label="Use this answer"><Icon name="arrow" /></button>
        </form>)
      if (i === edit && hint) {
        drawn.push(<div key="warn" {...put('warn')} className="dt-n dt-note warn">
          <Icon name="warning" /> A new answer replaces {hint}</div>)
      }
      if (i === n && asked?.enough && !failed) {
        drawn.push(<div key="offer" {...put('offer')} className="dt-n dt-note">
          Enough to recommend <button className="dt-btn go" onClick={finish}>See it</button></div>)
      }
    }
    if (waiting) {
      drawn.push(<div key="wait" {...put('wait')} className={`dt-n dt-wait${other ? ' slim' : ''}`}><Growing what={waiting} /></div>)
    } else if (failed) {
      drawn.push(<div key="error" {...put('error')} className="dt-n dt-note err" role="alert">
        <Icon name="warning" /> {failed.say}
        <button className="dt-btn go" onClick={() => void ask(tree, failed.what)}>Try again</button></div>)
    }
    // where a path ends: under both when they stand side by side, and under the answers being changed
    const kept = edit >= 0 ? (!phone && other?.at === edit ? other.result : null) : whole ? other!.result : null
    if ((whole || (edit >= 0 && !phone)) && tree.result) {
      drawn.push(<div key="end" {...put('end')} className={`dt-n dt-end${whole ? ' on' : ''}`}>{tree.result.title}</div>)
    }
    if (kept) drawn.push(<button key="kend" {...put('kend')} className="dt-n dt-end" onClick={cross}>{kept.title}</button>)
    if (both) {
      other!.steps.slice(other!.at, whole ? undefined : other!.at + 1).forEach((s, j) => {
        const i = other!.at + j
        if (j) drawn.push(<div key={`kq${i}`} {...put(`kq${i}`)} className="dt-n dt-q quiet slim">{s.question}</div>)
        drawn.push(
          <button key={`ka${i}`} {...put(`ka${i}`)} className="dt-n dt-o quiet slim" title="Follow this path"
            disabled={busy === 'next' || busy === 'finish'} onClick={cross}>
            {s.own && <Icon name="pen" size={14} />}{s.answer}</button>)
      })
    }
  }

  const r = view === 'done' ? tree?.result : null
  const hinge = r?.hinge && steps[r.hinge.step - 1] ? r.hinge : null
  const pair = r && tree && comparing(tree) ? compared(tree) : null
  const tick = (i: number) => {
    if (!tree || !r) return
    keep({ ...tree, result: { ...r, ticked: r.ticked.includes(i) ? r.ticked.filter((x) => x !== i) : [...r.ticked, i] } })
  }
  const glow = (i: number) => ({ onMouseEnter: () => setLit(i), onMouseLeave: () => setLit(-1),
    onFocus: () => setLit(i), onBlur: () => setLit(-1), onClick: () => reveal(boxes.current.get(answerKey(i))) })
  const saveButton = (words: string) => (tree?.saved && tree.group
    ? <button className="dt-btn line" onClick={() => void showOnBoard(tree.board, tree.group!)}>Show on board</button>
    : <button className="dt-btn go" onClick={() => void save()}>{words}</button>)

  const comparison = () => {
    if (!tree || !pair) return null
    const { a, b, title, rows, same } = pair
    return (
      <>
        <div className="dt-scroll">
          <h1>{title}</h1>
          <div className="dt-two">
            {[a, b].map((p, i) => (
              <div key={i} className="dt-way">
                <small>{p.answer}</small><b>{p.result.title}</b><p>{p.result.recommendation}</p>
                <button className="dt-btn line" onClick={() => settle(i === 0)}>Choose this</button>
              </div>))}
          </div>
          {rows.length > 0 && <><h2>Where they differ</h2>
          <table className="dt-cmp">
            <thead><tr><td /><th scope="col">{a.answer}</th><th scope="col">{b.answer}</th></tr></thead>
            <tbody>{rows.map((x) => <tr key={x.what}><th scope="row">{x.what}</th><td>{x.a}</td><td>{x.b}</td></tr>)}</tbody>
          </table></>}
          {same.length > 0 && <><h2>The same either way</h2><ul>{same.map((s) => <li key={s}>{s}</li>)}</ul></>}
          {busy === 'compare' && <div className="dt-wait full"><Growing what="compare" /></div>}
          {error?.what === 'compare' && !busy && (
            <div className="dt-note err full" role="alert"><Icon name="warning" /> {error.say}
              <button className="dt-btn go" onClick={() => void ask(tree, 'compare')}>Try again</button></div>)}
          {[...new Set([a.result.care, b.result.care])].map((c) => c && <p key={c} className="care">{c}</p>)}
        </div>
        <div className="dt-foot">{saveButton('Save both to board')}</div>
      </>)
  }

  return (
    <div ref={root} tabIndex={-1} role="main" aria-label="Decisions"
      className={`decide${phone ? ' phone' : narrow ? ' narrow' : ''}${view === 'done' ? ' done' : ''}`}>
      {drawer && narrow && <div className="dt-shade" onClick={() => setDrawer(false)} />}
      {(!narrow || drawer) && (
        <nav className={`dt-list${narrow ? ' drawer' : ''}`} aria-label="Your decisions">
          <header><h1>Decisions</h1>
            <button className="dt-btn ic" aria-label="New decision" title="New decision" onClick={fresh}><Icon name="plus" /></button>
            {narrow && <button className="dt-btn ic" autoFocus aria-label="Close the list" onClick={() => setDrawer(false)}><Icon name="x" /></button>}
          </header>
          <div className="dt-items">{trees.map(item)}</div>
          <footer><button className="dt-btn" onClick={() => { location.hash = '#/boards' }}><Icon name="grid" size={14} />Boards</button></footer>
        </nav>)}
      {narrow && !drawer && (
        <div className="dt-bar dt-menu">
          <button className="dt-btn ic" aria-label="Your decisions" onClick={() => setDrawer(true)}><Icon name="lines" /></button>
        </div>)}
      <div ref={stage} className="dt-stage" {...pan}
        onFocus={(e) => { if (!phone && e.target.matches(':focus-visible')) reveal(e.target.closest<HTMLElement>('.dt-n')) }}
        style={phone && view === 'done' ? { height: geo.height } : undefined}>
        {view === 'tree' && edit < 0 && (
          <div className="dt-top"><div className="dt-bar">
            <button className="dt-btn fin" disabled={n < 2 || !!busy} onClick={finish}>Finish</button>
          </div></div>)}
        <div className={`dt-world${glide ? ' glide' : ''}`}
          style={{ transform: phone ? 'none' : `translate(${cam.x}px,${cam.y}px) scale(${cam.k})`,
            ['--col' as string]: `${col}px`, ...(phone ? { width: size.sw, height: geo.height } : {}) }}>
          <svg className="dt-edges" aria-hidden="true">
            {geo.edges.map((e, i) => <path key={i} className={e.c} d={e.d} />)}
          </svg>
          {drawn}
        </div>
      </div>
      {tree && r && (
        <aside className="dt-side" aria-label={pair ? 'Two ways compared' : 'Recommendation'}>
          {pair ? comparison() : <>
            <div className="dt-scroll">
              <h1>{r.title}</h1>
              <p className="rec">{r.recommendation}</p>
              {r.summary && <><h2>Summary</h2><p>{r.summary}</p></>}
              {r.because.length > 0 && <h2>Because you chose</h2>}
              {r.because.map((b) => steps[b.step - 1] && (
                <button key={b.step} className="dt-why" {...glow(b.step - 1)}><b>{steps[b.step - 1].answer}</b>{b.why}</button>))}
              {(hinge || r.risk) && <h2>What would change this</h2>}
              {hinge && (
                <button className="dt-why" {...glow(hinge.step - 1)}>
                  <b>{hinge.if}</b>instead of “{steps[hinge.step - 1].answer}”: {hinge.then}</button>)}
              {r.risk && <div className="dt-why plain"><b>What could go wrong</b>{r.risk}</div>}
              <h2>First steps</h2>
              {r.first_steps.map((s, i) => (
                <label key={i} className="dt-do">
                  <input type="checkbox" checked={r.ticked.includes(i)} onChange={() => tick(i)} />{s}
                </label>))}
              {r.cards.length > 0 && <h2>From your cards</h2>}
              {r.cards.map((c) => (
                <button key={c.id} className="dt-why" onClick={() => void showOnBoard(tree.board, c.id)}><b>{c.title || 'Untitled'}</b></button>))}
              {!r.cards.length && <p className="care">From general knowledge, not from your cards.</p>}
              {r.care && <p className="care">{r.care}</p>}
            </div>
            <div className="dt-foot">
              {bothDone(tree) ? <button className="dt-btn" onClick={again}>Compare again</button>
                : n < MOST && <button className="dt-btn" onClick={more}>Keep going</button>}
              {saveButton('Save to board')}
            </div>
          </>}
        </aside>
      )}
    </div>
  )
}
