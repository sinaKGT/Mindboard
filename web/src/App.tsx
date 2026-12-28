import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react'

import { api } from './api'
import { Canvas } from './Canvas'
// the welcome page: two signs in sand, the first thing you see (DESIGN.md 43)
const Welcome = lazy(() => import('./experts/Welcome').then((m) => ({ default: m.Welcome }))
  .catch((err) => {
    if (!sessionStorage.getItem('mb_reloaded')) { sessionStorage.setItem('mb_reloaded', '1'); location.reload() }
    throw err
  }))
// the Decisions page, at #/decisions or #/decisions/<board> (DESIGN.md 98)
const Decide = lazy(() => import('./Decide').then((m) => ({ default: m.Decide }))
  .catch((err) => {
    if (!sessionStorage.getItem('mb_reloaded')) { sessionStorage.setItem('mb_reloaded', '1'); location.reload() }
    throw err
  }))
// the Experts page brings three.js: loaded only when it is opened
// (after an update, a tab still open asks for the old build's file: reload once to get the new one)
const ExpertsPage = lazy(() => import('./experts/ExpertsPage').then((m) => ({ default: m.ExpertsPage }))
  .catch((err) => {
    if (!sessionStorage.getItem('mb_reloaded')) { sessionStorage.setItem('mb_reloaded', '1'); location.reload() }
    throw err
  }))
import { Launcher } from './Launcher'
import { Palette } from './Palette'
import { useStore } from './store'
import { applyTheme } from './theme'
import { useUI } from './ui'

export default function App() {
  const boardId = useStore((s) => s.boardId)
  const settings = useStore((s) => s.board?.settings)
  const toast = useStore((s) => s.toast)
  const say = useStore((s) => s.say)
  const open = useStore((s) => s.open)
  const setUI = useUI((s) => s.set)
  const fileRef = useRef<HTMLInputElement>(null)
  // the Experts page lives at #/experts (DESIGN.md 40)
  // which page without a board: the welcome (''), your boards, or your experts
  const [page, setPage] = useState(location.hash)

  // a board's own theme while it is open; the first page sets its own (DESIGN.md 57)
  useEffect(() => { if (boardId) applyTheme(settings) }, [settings, boardId])

  // The open board lives in the URL, so a refresh keeps your place and the
  // browser's back button walks out of a board the way you'd expect.
  useEffect(() => {
    const fromHash = () => {
      setPage(location.hash)
      const id = location.hash.match(/^#\/b\/([0-9A-Za-z]{26})/)?.[1] ?? null
      const current = useStore.getState().boardId
      if (id && id !== current) void useStore.getState().open(id)
      else if (!id && current) useStore.getState().close()
    }
    fromHash()
    window.addEventListener('hashchange', fromHash)
    return () => window.removeEventListener('hashchange', fromHash)
  }, [])

  useEffect(() => {
    // leaving a board goes back to your boards - or to the expert's conversation
    // that opened it (DESIGN.md 44); the other pages keep their place
    const h = location.hash
    const back = sessionStorage.getItem('mb_xp_return') ? '#/experts' : '#/boards'
    const want = boardId ? `#/b/${boardId}` : (h === '#/experts' || h === '#/boards' || h.startsWith('#/decisions') || h === '' || h === '#/'
      ? (h === '#/' ? '' : h) : back)
    if (location.hash !== want) {
      if (boardId && !/^#\/b\//.test(location.hash)) {
        // opening a board is a step forward: the page it was opened from - your
        // boards, a group of them, the experts - stays behind it, so the
        // browser's back button returns there (DESIGN.md 67)
        history.pushState({ mbBoard: true }, '', location.pathname + want)
      } else if (!boardId && history.state?.mbBoard) {
        history.back()   // leaving by the board's own button: the same step back
      } else {
        history.replaceState({}, '', location.pathname + want)
      }
    }
    setPage(want)   // pushState and replaceState fire no hashchange
  }, [boardId])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setUI('paletteOpen', !useUI.getState().paletteOpen)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [setUI])

  const pickBundle = useCallback(() => fileRef.current?.click(), [])

  const doImport = async (file: File) => {
    try {
      const result = await api.importBundle(file)
      if (result.kind === 'board') {
        say(`imported "${result.title}" - ${result.node_count} nodes`)
        await open(result.id)
        return
      }
      const { restored, skipped, failed } = result
      const parts = [`restored ${restored.length} board${restored.length === 1 ? '' : 's'}`]
      if (skipped.length) parts.push(`${skipped.length} already here`)
      if (failed.length) parts.push(`${failed.length} failed`)
      say(parts.join(' \u00b7 '), failed.length > 0)
      if (restored.length === 1) await open(restored[0].id)
      else window.dispatchEvent(new CustomEvent('mb:boards-changed'))
    } catch (e: any) {
      say(e.message, true)
    }
  }

  return (
    <>
      {boardId ? <Canvas />
        : page === '#/experts' ? <Suspense fallback={null}><ExpertsPage /></Suspense>
        : page.startsWith('#/decisions') ? <Suspense fallback={null}><Decide board={page.split('/')[2] ?? ''} /></Suspense>
        : page === '#/boards' ? <Launcher onImport={pickBundle} />
        : <Suspense fallback={null}><Welcome /></Suspense>}
      <Palette onImport={pickBundle} />
      <input ref={fileRef} type="file" accept=".mindboard,.zip" hidden
        onChange={(e) => {
          const f = e.target.files?.[0]
          e.target.value = ''
          if (f) void doImport(f)
        }} />
      {toast && <div className={`toast ${toast.err ? 'err' : ''}`}>{toast.msg}</div>}
    </>
  )
}
