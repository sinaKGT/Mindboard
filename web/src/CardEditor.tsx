/** Writing a card the way it will look (DESIGN.md 94).
 *
 *  The card's text stays Markdown (cardDoc.ts); this edits it as it is
 *  drawn, with TipTap. A round format row sits above the card while it is
 *  written (the card's own bar, §71, steps aside), "/" at the start of a
 *  line or after a space offers the tools by name, and "@" names another
 *  card (§93). The same editor opens wide, over the board, for long writing.
 *  Loaded the first time a card is edited, so a board opens no slower.
 */
import { NodeToolbar, Position } from '@xyflow/react'
import { EditorContent, useEditor, type Editor } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import { TaskItem, TaskList } from '@tiptap/extension-list'
import { TableRow } from '@tiptap/extension-table'
import { Placeholder } from '@tiptap/extensions'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

import { fromDoc, toDoc } from './cardDoc'
import { alignColumn, Callout, CardCell, CardHeader, CardRef, CardTable, inTable, setTableLook,
         setTint, tableLook, Tint } from './cardExtensions'
import { api } from './api'
import { Icon } from './icons'
import { accentOf, beautifyNote, bodyText, cardChoices, choiceLabel, placeOf, saveCard, sizeOf } from './nodes'
import { LOOKS, NAMED, type Named } from './Prose'
import { useStore } from './store'
import { atQuery, plainTitle, URL_ONLY } from './text'
import type { MNode } from './types'
import { useUI } from './ui'

const titleOf = (id: string) => plainTitle(useStore.getState().nodes[id]?.title ?? '') || 'Untitled'

/** a press on a tool keeps the caret where it was */
const keep = (e: React.MouseEvent) => e.preventDefault()

// --------------------------------------------------------------- "/" -- //

type Tool = { key: string; label: string; icon: ReactNode; words: string; run: (e: Editor) => void }

const txt = (s: string) => <span className="fmt-glyph">{s}</span>
const TOOLS: Tool[] = [
  { key: 'h1', label: 'Heading 1', icon: txt('H1'), words: 'heading title big',
    run: (e) => e.chain().focus().setNode('heading', { level: 1 }).run() },
  { key: 'h2', label: 'Heading 2', icon: txt('H2'), words: 'heading subtitle',
    run: (e) => e.chain().focus().setNode('heading', { level: 2 }).run() },
  { key: 'h3', label: 'Heading 3', icon: txt('H3'), words: 'heading small',
    run: (e) => e.chain().focus().setNode('heading', { level: 3 }).run() },
  { key: 'bullets', label: 'Bullet list', icon: <Icon name="bullets" />, words: 'list unordered',
    run: (e) => e.chain().focus().toggleBulletList().run() },
  { key: 'numbers', label: 'Numbered list', icon: <Icon name="numbers" />, words: 'list ordered steps',
    run: (e) => e.chain().focus().toggleOrderedList().run() },
  { key: 'tasks', label: 'Task list', icon: <Icon name="tasks" />, words: 'todo checkbox check',
    run: (e) => e.chain().focus().toggleTaskList().run() },
  { key: 'table', label: 'Table', icon: <Icon name="table" />, words: 'grid rows columns',
    run: (e) => e.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run() },
  { key: 'note', label: 'Note', icon: <Icon name="note" />, words: 'callout info box',
    run: (e) => e.chain().focus().wrapIn('callout', { kind: 'note' }).run() },
  { key: 'tip', label: 'Tip', icon: <Icon name="bulb" />, words: 'callout idea box',
    run: (e) => e.chain().focus().wrapIn('callout', { kind: 'tip' }).run() },
  { key: 'warning', label: 'Warning', icon: <Icon name="warning" />, words: 'callout careful important box',
    run: (e) => e.chain().focus().wrapIn('callout', { kind: 'warning' }).run() },
  { key: 'quote', label: 'Quote', icon: <Icon name="quote" />, words: 'blockquote cite',
    run: (e) => e.chain().focus().toggleBlockquote().run() },
  { key: 'code', label: 'Code', icon: <Icon name="code" />, words: 'block monospace',
    run: (e) => e.chain().focus().toggleCodeBlock().run() },
  { key: 'divider', label: 'Divider', icon: <Icon name="minus" />, words: 'line rule separator hr',
    run: (e) => e.chain().focus().setHorizontalRule().run() },
  { key: 'formula', label: 'Formula', icon: <Icon name="formula" />, words: 'maths math equation latex',
    run: (e) => { const at = e.state.selection.from; e.chain().focus().insertContent('$$').setTextSelection(at + 1).run() } },
]

function toolsFor(query: string): Tool[] {
  const q = query.toLowerCase()
  if (!q) return TOOLS
  return TOOLS.filter((t) => `${t.key} ${t.label} ${t.words}`.toLowerCase().split(/\s+/).some((w) => w.startsWith(q)))
}

// ------------------------------------------------------------ menus -- //

type Pick =
  | { kind: 'slash'; from: number; to: number; query: string; at: number }
  | { kind: 'card'; from: number; to: number; query: string; at: number }

/** what the caret is in the middle of typing: "/ta" or "@ba" */
function picking(editor: Editor, was: Pick | null): Pick | null {
  const { selection } = editor.state
  if (!selection.empty) return null
  const { $from } = selection
  if ($from.parent.type.name === 'codeBlock') return null
  const before = $from.parent.textBetween(0, $from.parentOffset, '\n', '\ufffc')
  const start = $from.pos - $from.parentOffset
  const slash = before.match(/(?:^|\s)\/([a-z0-9]{0,15})$/i)
  if (slash) {
    const from = start + before.length - slash[1].length - 1
    const same = was?.kind === 'slash' && was.from === from && was.query === slash[1]
    return { kind: 'slash', from, to: $from.pos, query: slash[1], at: same ? was.at : 0 }
  }
  const at = atQuery(before, before.length)
  if (at) {
    const same = was?.kind === 'card' && was.from === start + at.start && was.query === at.query
    return { kind: 'card', from: start + at.start, to: $from.pos, query: at.query, at: same ? was.at : 0 }
  }
  return null
}

// ----------------------------------------------------------- editor -- //

export default function CardEditor({ node, placeholder, bodyPlaceholder, wide = false, closeRef }: {
  node: MNode; placeholder: string; bodyPlaceholder: string; wide?: boolean
  /** the sheet's way to close it from the board behind */
  closeRef?: React.MutableRefObject<(() => void) | null>
}) {
  const setUI = useUI((s) => s.set)
  const [title, setTitle] = useState(node.title)
  const titleRef = useRef<HTMLInputElement>(null)
  const wrap = useRef<HTMLDivElement>(null)
  const dirty = useRef(false)
  const done = useRef(false)
  const idle = useRef<ReturnType<typeof setTimeout>>()
  const [pick, setPick] = useState<Pick | null>(null)
  const pickRef = useRef<Pick | null>(null)
  pickRef.current = pick
  const titleNow = useRef(title)
  titleNow.current = title

  const save = (ed: Editor | null): boolean => {
    clearTimeout(idle.current)
    const current = useStore.getState().nodes[node.id] ?? node
    const text = ed && dirty.current ? fromDoc(ed.getJSON() as never) : bodyText(current)
    if (!saveCard(current, titleNow.current, text)) { done.current = true; setUI('editingId', null); return false }
    return true
  }
  const finish = (ed: Editor | null) => {
    if (done.current) return
    done.current = true
    save(ed)
    if (wide) setUI('wideId', null)
    else setUI('editingId', null)
  }
  const touch = (ed: Editor) => { clearTimeout(idle.current); idle.current = setTimeout(() => save(ed), 1500) }

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [1, 2, 3] },
        link: { openOnClick: false, autolink: true, protocols: ['http', 'https'],
                isAllowedUri: (url) => /^https?:\/\//i.test(url) },
      }),
      TaskList, TaskItem.configure({ nested: true }),
      CardTable.configure({ resizable: false }), TableRow, CardHeader, CardCell,
      Tint, Callout, CardRef.configure({ titleOf }),
      Placeholder.configure({ placeholder: `${bodyPlaceholder}  Type / for tools` }),
    ],
    content: toDoc(bodyText(node)) as never,
    autofocus: wide ? 'end' : false,
    shouldRerenderOnTransaction: true,
    editorProps: {
      attributes: { class: 'mb-editor nodrag nopan nowheel', spellcheck: 'true' },
      handleKeyDown: (_view, e) => {
        const p = pickRef.current
        const ed = edRef.current
        if (p && ed) {
          const n = p.kind === 'slash' ? toolsFor(p.query).length : cardChoices(node, p.query).length
          if (e.key === 'Escape') { setPick(null); return true }
          if (n && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
            setPick({ ...p, at: (p.at + (e.key === 'ArrowDown' ? 1 : n - 1)) % n }); return true
          }
          if (n && (e.key === 'Enter' || e.key === 'Tab')) { choose(ed, p, Math.min(p.at, n - 1)); return true }
        }
        if (e.key === 'Escape' || (e.key === 'Enter' && (e.metaKey || e.ctrlKey))) { finish(ed); return true }
        return false
      },
      handlePaste: (_view, e) => {
        // pasting a bare link into an empty text card makes the link (§ before 94)
        const ed = edRef.current
        if (node.type !== 'text' || titleNow.current || !ed || !ed.isEmpty) return false
        const t = e.clipboardData?.getData('text/plain').trim() ?? ''
        if (!URL_ONLY.test(t)) return false
        done.current = true
        clearTimeout(idle.current)
        saveCard(node, '', t)
        setUI('editingId', null)
        return true
      },
    },
    onUpdate: ({ editor: ed }) => { dirty.current = true; touch(ed); setPick((was) => picking(ed, was)) },
    onSelectionUpdate: ({ editor: ed }) => setPick((was) => (was ? picking(ed, was) : null)),
  })
  const edRef = useRef<Editor | null>(null)
  edRef.current = editor
  if (closeRef) closeRef.current = () => finish(edRef.current)

  // the title first, as before; the text when the card has a title already
  useEffect(() => {
    if (wide || !editor) return
    if (node.title) editor.commands.focus('end')
    else titleRef.current?.focus()
  }, [editor])
  // leaving the editor without Esc - a click on the board - keeps the text
  useEffect(() => () => { if (!done.current) { done.current = true; save(edRef.current) } }, [])

  const choose = (ed: Editor, p: Pick, i: number) => {
    if (p.kind === 'slash') {
      const tool = toolsFor(p.query)[i]
      if (!tool) return
      ed.chain().focus().deleteRange({ from: p.from, to: p.to }).run()
      tool.run(ed)
    } else {
      const other = cardChoices(node, p.query)[i]
      if (!other) return
      ed.chain().focus().deleteRange({ from: p.from, to: p.to })
        .insertContent([{ type: 'cardRef', attrs: { id: other.id } }, { type: 'text', text: ' ' }]).run()
    }
    setPick(null)
  }

  /** focus left the card's editor and its tools: the writing is done */
  const onBlur = (e: React.FocusEvent) => {
    if (wide) return    // the sheet closes by Esc, its button or the board behind it
    const to = e.relatedTarget as HTMLElement | null
    if (to && (wrap.current?.contains(to) || to.closest('.card-editing-ui'))) return
    finish(edRef.current)
  }

  const fs = sizeOf(node)
  const row = editor && (
    <FormatRow editor={editor} node={node} wide={wide}
      onWide={() => { if (save(editor)) { done.current = true; setUI('editingId', null); setUI('wideId', node.id) } }}
      onClose={() => finish(editor)} />
  )
  return (
    <div ref={wrap} className={`body card-editor${wide ? ' wide' : ''}`} onBlur={onBlur}
      style={{ ['--node-color' as string]: accentOf(node) }}>
      {wide && <div className="sheet-head card-editing-ui">{row}</div>}
      <input ref={titleRef} className="title-input nodrag" value={title} placeholder={placeholder}
        style={wide ? undefined : { fontSize: fs + 1 }}
        onChange={(e) => { setTitle(e.target.value); if (editor) touch(editor) }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === 'ArrowDown') { e.preventDefault(); editor?.commands.focus('start') }
          if (e.key === 'Escape') finish(editor)
        }} />
      <div className="text" style={wide ? undefined : { fontSize: fs }}>
        <EditorContent editor={editor} />
      </div>
      {!wide && row && (
        <NodeToolbar isVisible position={Position.Top} align="center" offset={30}
          className="card-tools-bar card-editing-ui nodrag nopan nowheel">{row}</NodeToolbar>
      )}
      {editor && pick && <PickMenu editor={editor} node={node} pick={pick}
        onHover={(at) => setPick({ ...pick, at })} onChoose={(i) => choose(editor, pick, i)} />}
    </div>
  )
}

/** the "/" tools or the "@" cards, under the caret */
function PickMenu({ editor, node, pick, onHover, onChoose }: {
  editor: Editor; node: MNode; pick: Pick; onHover: (at: number) => void; onChoose: (i: number) => void
}) {
  let at: { left: number; bottom: number }
  try { at = editor.view.coordsAtPos(pick.to) } catch { return null }
  const style = { left: at.left, top: at.bottom + 6 }
  if (pick.kind === 'slash') {
    const tools = toolsFor(pick.query)
    if (!tools.length) return null
    return createPortal(
      <div className="fmt-pick card-editing-ui" style={style} role="listbox" aria-label="Tools" onMouseDown={keep}>
        {tools.map((t, i) => (
          <div key={t.key} role="option" aria-selected={i === pick.at} className={`fmt-pick-it${i === pick.at ? ' on' : ''}`}
            onMouseEnter={() => onHover(i)} onClick={() => onChoose(i)}>
            <span className="fmt-pick-icon">{t.icon}</span>{t.label}
          </div>
        ))}
      </div>, document.body)
  }
  const cards = cardChoices(node, pick.query)
  if (!cards.length && /\s/.test(pick.query)) return null
  return createPortal(
    <div className="fmt-pick card-editing-ui" style={style} role="listbox" aria-label="Name a card" onMouseDown={keep}>
      {cards.length ? cards.map((other, i) => {
        const where = placeOf(other, node)
        return (
          <div key={other.id} role="option" aria-selected={i === pick.at} className={`fmt-pick-it${i === pick.at ? ' on' : ''}`}
            onMouseEnter={() => onHover(i)} onClick={() => onChoose(i)}>
            <span className="pick-bar" style={{ background: accentOf(other) }} />
            <span className="pick-title">{choiceLabel(other)}</span>
            {where && <span className="pick-where">{where}</span>}
          </div>
        )
      }) : <div className="pick-none">No card called "{pick.query}"</div>}
    </div>, document.body)
}

// ------------------------------------------------------- format row -- //

type Menu = 'heading' | 'colour' | 'table' | 'more' | null

function FmtButton({ k, title, active, onClick, children, menu }: {
  k?: Menu; title: string; active?: boolean; onClick: () => void; children: ReactNode; menu: Menu
}) {
  return (
    <button className={`fmt-b${active ? ' on' : ''}${k && menu === k ? ' open' : ''}`} title={title}
      aria-label={title} aria-pressed={active} onMouseDown={keep} onClick={onClick}>{children}</button>
  )
}

function FormatRow({ editor, node, wide, onWide, onClose }: {
  editor: Editor; node: MNode; wide: boolean; onWide: () => void; onClose: () => void
}) {
  const boardId = useStore((s) => s.boardId)
  /** Beautify from the row (DESIGN.md 94): laid out in place, then kept or undone */
  const [laying, setLaying] = useState<'busy' | 'done' | null>(null)
  const beautify = async () => {
    if (!boardId || laying === 'busy') return
    setLaying('busy')
    try {
      const got = await api.beautify(boardId, { title: node.title, text: fromDoc(editor.getJSON() as never),
                                                colour: node.style.color })
      if (!got.changed) { setLaying(null); useStore.getState().say(beautifyNote(got.why)); return }
      editor.chain().focus().setContent(toDoc(got.text) as never, { emitUpdate: true }).run()
      setLaying('done')
    } catch (e: any) {
      setLaying(null)
      useStore.getState().say(e.message || 'Could not beautify this card')
    }
  }
  const [menu, setMenu] = useState<Menu>(null)
  const [href, setHref] = useState<string | null>(null)
  const bar = useRef<HTMLDivElement>(null)
  const flip = (m: Menu) => setMenu((v) => (v === m ? null : m))
  const run = (f: () => void) => { f(); setMenu(null) }
  const on = (name: string, attrs?: Record<string, unknown>) => editor.isActive(name, attrs)
  const tint = editor.getAttributes('tint') as { c?: Named | null; h?: Named | null }
  const table = inTable(editor)
  const level = [1, 2, 3].find((l) => on('heading', { level: l }))
  // a menu opens above the row, or below when the window's top would cut it
  useLayoutEffect(() => {
    const m = bar.current?.querySelector<HTMLElement>(':scope > .fmt-menu')
    if (!m) return
    m.classList.remove('below')
    if (!wide && m.getBoundingClientRect().top < 8) m.classList.add('below')
  })
  return (
    <div ref={bar} className={`fmt-bar card-editing-ui${wide ? ' in-sheet' : ''}`} role="toolbar" aria-label="Format"
      onDoubleClick={(e) => e.stopPropagation()}>
      <FmtButton menu={menu} k="heading" title="Heading" active={!!level} onClick={() => flip('heading')}>{txt(level ? `H${level}` : 'H')}</FmtButton>
      <FmtButton menu={menu} title="Bold  (Ctrl+B)" active={on('bold')} onClick={() => editor.chain().focus().toggleBold().run()}>
        <b className="fmt-glyph">B</b></FmtButton>
      <FmtButton menu={menu} title="Italic  (Ctrl+I)" active={on('italic')} onClick={() => editor.chain().focus().toggleItalic().run()}>
        <i className="fmt-glyph serif">I</i></FmtButton>
      <FmtButton menu={menu} title="Underline  (Ctrl+U)" active={on('underline')} onClick={() => editor.chain().focus().toggleUnderline().run()}>
        <u className="fmt-glyph">U</u></FmtButton>
      <span className="fmt-sep" />
      <FmtButton menu={menu} k="colour" title="Colour and highlight" active={!!(tint.c || tint.h)} onClick={() => flip('colour')}>
        <span className={`fmt-dot${tint.c ? ` c-${tint.c}` : ''}`} /></FmtButton>
      <span className="fmt-sep" />
      <FmtButton menu={menu} title="Bullet list" active={on('bulletList')} onClick={() => editor.chain().focus().toggleBulletList().run()}>
        <Icon name="bullets" /></FmtButton>
      <FmtButton menu={menu} title="Task list" active={on('taskList')} onClick={() => editor.chain().focus().toggleTaskList().run()}>
        <Icon name="tasks" /></FmtButton>
      <FmtButton menu={menu} k="table" title={table ? 'This table' : 'Table'} active={table}
        onClick={() => table ? flip('table')
          : run(() => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run())}>
        <Icon name="table" /></FmtButton>
      <FmtButton menu={menu} k="more" title="More" onClick={() => flip('more')}><Icon name="more" /></FmtButton>
      <span className="fmt-sep" />
      {laying === 'done'
        ? <span className="fmt-laid">
            <button className="fmt-chip on" onMouseDown={keep} onClick={() => setLaying(null)}>Keep</button>
            <button className="fmt-chip" onMouseDown={keep}
              onClick={() => { editor.chain().focus().undo().run(); setLaying(null) }}>Undo</button>
          </span>
        : <FmtButton menu={menu} title={laying === 'busy' ? 'Laying it out…' : 'Beautify'}
            active={false} onClick={() => void beautify()}>
            <span className={laying === 'busy' ? 'fmt-busy' : ''} style={{ display: 'inline-flex' }}>
              <Icon name="sparkle" /></span></FmtButton>}
      {wide
        ? <FmtButton menu={menu} title="Done  (Esc)" onClick={onClose}><Icon name="x" /></FmtButton>
        : <FmtButton menu={menu} title="Open wide" onClick={onWide}><Icon name="expand" /></FmtButton>}

      {menu === 'heading' && (
        <div className="fmt-menu list">
          {[0, 1, 2, 3].map((l) => (
            <button key={l} className={`fmt-item${(level ?? 0) === l ? ' on' : ''}`} onMouseDown={keep}
              onClick={() => run(() => l ? editor.chain().focus().setNode('heading', { level: l }).run()
                                         : editor.chain().focus().setParagraph().run())}>
              <span className={`fmt-h h${l}`}>{l ? `Heading ${l}` : 'Text'}</span>
            </button>
          ))}
        </div>
      )}
      {menu === 'colour' && (
        <div className="fmt-menu colours">
          <div className="fmt-swatches" aria-label="Text colour">
            {NAMED.map((c) => (
              <button key={c} className={`fmt-sw c-${c}${tint.c === c ? ' on' : ''}`} title={c} aria-label={`Text ${c}`}
                onMouseDown={keep} onClick={() => setTint(editor, { c: tint.c === c ? null : c })} />
            ))}
            <button className="fmt-sw none" title="No colour" aria-label="No colour" onMouseDown={keep}
              onClick={() => setTint(editor, { c: null })}><Icon name="x" size={11} /></button>
          </div>
          <span className="fmt-sep v" />
          <div className="fmt-swatches" aria-label="Highlight">
            {(['yellow', 'green', 'blue', 'pink'] as Named[]).map((h) => (
              <button key={h} className={`fmt-sw hl h-${h}${tint.h === h ? ' on' : ''}`} title={`${h} highlight`}
                aria-label={`Highlight ${h}`} onMouseDown={keep}
                onClick={() => setTint(editor, { h: tint.h === h ? null : h })} />
            ))}
          </div>
        </div>
      )}
      {menu === 'table' && (
        <div className="fmt-menu table">
          <div className="fmt-grid">
            <button onMouseDown={keep} onClick={() => editor.chain().focus().addRowAfter().run()}>+ Row</button>
            <button onMouseDown={keep} onClick={() => editor.chain().focus().addColumnAfter().run()}>+ Column</button>
            <button onMouseDown={keep} onClick={() => editor.chain().focus().deleteRow().run()}>− Row</button>
            <button onMouseDown={keep} onClick={() => editor.chain().focus().deleteColumn().run()}>− Column</button>
          </div>
          <div className="fmt-line">
            <span className="fmt-cap">Column</span>
            {(['left', 'center', 'right'] as const).map((a) => (
              <button key={a} className="fmt-b" title={`Align ${a}`} aria-label={`Align ${a}`} onMouseDown={keep}
                onClick={() => alignColumn(editor, a)}><Icon name={`align-${a}`} /></button>
            ))}
          </div>
          <div className="fmt-line">
            <span className="fmt-cap">Look</span>
            {LOOKS.map((l) => (
              <button key={l} className={`fmt-chip${tableLook(editor) === l ? ' on' : ''}`} onMouseDown={keep}
                onClick={() => setTableLook(editor, l)}>{l[0].toUpperCase() + l.slice(1)}</button>
            ))}
          </div>
          <div className="fmt-line">
            <span className="fmt-cap">Cell</span>
            {NAMED.map((c) => (
              <button key={c} className={`fmt-sw hl h-${c}`} title={`${c} cell`} aria-label={`Cell ${c}`} onMouseDown={keep}
                onClick={() => editor.chain().focus().setCellAttribute('bg', c).run()} />
            ))}
            <button className="fmt-sw none" title="No colour" aria-label="No cell colour" onMouseDown={keep}
              onClick={() => editor.chain().focus().setCellAttribute('bg', null).run()}><Icon name="x" size={11} /></button>
          </div>
          <div className="fmt-line">
            <button className="fmt-chip" onMouseDown={keep} onClick={() => editor.chain().focus().toggleHeaderRow().run()}>
              Header row</button>
            <button className="fmt-chip danger" onMouseDown={keep}
              onClick={() => run(() => editor.chain().focus().deleteTable().run())}>Delete table</button>
          </div>
        </div>
      )}
      {menu === 'more' && (
        <div className="fmt-menu list">
          {TOOLS.filter((t) => !['h1', 'h2', 'h3', 'bullets', 'tasks', 'table'].includes(t.key)).map((t) => (
            <button key={t.key} className="fmt-item" onMouseDown={keep} onClick={() => run(() => t.run(editor))}>
              <span className="fmt-pick-icon">{t.icon}</span>{t.label}
            </button>
          ))}
          <button className={`fmt-item${on('strike') ? ' on' : ''}`} onMouseDown={keep}
            onClick={() => run(() => editor.chain().focus().toggleStrike().run())}>
            <span className="fmt-pick-icon"><s className="fmt-glyph">S</s></span>Strikethrough
          </button>
          {href === null
            ? <button className={`fmt-item${on('link') ? ' on' : ''}`} onMouseDown={keep}
                onClick={() => setHref(editor.getAttributes('link').href ?? 'https://')}>
                <span className="fmt-pick-icon"><Icon name="link" /></span>Link
              </button>
            : <form className="fmt-link" onSubmit={(e) => {
                e.preventDefault()
                const u = href.trim()
                const chain = editor.chain().focus().extendMarkRange('link')
                if (/^https?:\/\/\S+$/i.test(u)) chain.setLink({ href: u }).run(); else chain.unsetLink().run()
                setHref(null); setMenu(null)
              }}>
                <input autoFocus value={href} aria-label="Link address" onChange={(e) => setHref(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setHref(null) } }} />
                <button type="submit" className="fmt-b" title="Set link" aria-label="Set link"><Icon name="check" /></button>
              </form>}
        </div>
      )}
    </div>
  )
}

// ------------------------------------------------------- open wide -- //

/** the card being written wide, over the dimmed board */
export function CardSheet() {
  const id = useUI((s) => s.wideId)
  const node = useStore((s) => (id ? s.nodes[id] : undefined))
  const setUI = useUI((s) => s.set)
  const closeRef = useRef<(() => void) | null>(null)
  useEffect(() => { if (id && !node) setUI('wideId', null) }, [id, node])
  if (!id || !node) return null
  return createPortal(
    <div className="card-sheet-back" onMouseDown={(e) => { if (e.target === e.currentTarget) { e.preventDefault(); closeRef.current?.() } }}>
      <div className="card-sheet" role="dialog" aria-label="Write this card">
        <CardEditor key={id} node={node} wide placeholder="Untitled" bodyPlaceholder="Write here..." closeRef={closeRef} />
      </div>
    </div>, document.body)
}
