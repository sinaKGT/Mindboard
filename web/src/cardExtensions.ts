/** The editor's own pieces beyond TipTap's kit (DESIGN.md 94): a colour or
 *  highlight by name, callouts, a card named with @, and tables that carry
 *  a look, column alignment and cell colours. Each matches a mark of the
 *  card's Markdown (cardDoc.ts) one to one. */
import { Mark, Node, mergeAttributes, type Editor } from '@tiptap/react'
import { Table, TableCell, TableHeader } from '@tiptap/extension-table'
import { TableMap } from '@tiptap/pm/tables'
import { NAMED, type Align, type Named } from './Prose'

/** A pasted colour as the nearest named one, or none: black, white and greys
 *  are ordinary text, not a colour anyone chose (DESIGN.md 94). */
export function nearestNamed(css: string | null | undefined): Named | null {
  if (!css) return null
  const m = css.match(/rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)(?:[,\s/]+([\d.]+))?/)
  let r: number, g: number, b: number
  if (m) {
    if (m[4] !== undefined && Number(m[4]) < 0.2) return null
    ;[r, g, b] = [Number(m[1]), Number(m[2]), Number(m[3])]
  } else {
    const h = css.trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i)
    if (!h) return (NAMED as readonly string[]).includes(css) ? css as Named : null
    const x = h[1].length === 3 ? h[1].split('').map((c) => c + c).join('') : h[1]
    ;[r, g, b] = [0, 2, 4].map((i) => parseInt(x.slice(i, i + 2), 16))
  }
  const max = Math.max(r, g, b) / 255, min = Math.min(r, g, b) / 255
  const l = (max + min) / 2
  const s = max === min ? 0 : (max - min) / (1 - Math.abs(2 * l - 1))
  if (s < 0.25 || l < 0.12 || l > 0.94) return null
  const rr = r / 255, gg = g / 255, bb = b / 255, d = max - min
  let hue = max === rr ? ((gg - bb) / d) % 6 : max === gg ? (bb - rr) / d + 2 : (rr - gg) / d + 4
  hue = (hue * 60 + 360) % 360
  if (hue < 15 || hue >= 345) return 'red'
  if (hue < 40) return 'orange'
  if (hue < 70) return 'yellow'
  if (hue < 170) return 'green'
  if (hue < 250) return 'blue'
  if (hue < 290) return 'purple'
  return 'pink'
}

const named = (v: string | null | undefined): Named | null =>
  v && (NAMED as readonly string[]).includes(v) ? v as Named : null

/** "[words]{c=pink h=yellow}": a text colour and a highlight, by name */
export const Tint = Mark.create({
  name: 'tint',
  addAttributes() {
    return { c: { default: null, rendered: false }, h: { default: null, rendered: false } }
  },
  parseHTML() {
    return [
      { tag: 'span', getAttrs: (el) => {
        const e = el as HTMLElement
        const c = named(e.dataset.c) ?? nearestNamed(e.style.color)
        const h = named(e.dataset.h) ?? nearestNamed(e.style.backgroundColor)
        return c || h ? { c, h } : false
      } },
      { tag: 'mark', getAttrs: (el) => ({ c: null, h: nearestNamed((el as HTMLElement).style.backgroundColor) ?? 'yellow' }) },
      { tag: 'font[color]', getAttrs: (el) => {
        const c = nearestNamed((el as HTMLElement).getAttribute('color'))
        return c ? { c, h: null } : false
      } },
    ]
  },
  renderHTML({ mark }) {
    const { c, h } = mark.attrs as { c: Named | null; h: Named | null }
    return ['span', { class: `mb-tint${c ? ` c-${c}` : ''}${h ? ` h-${h}` : ''}`,
                      ...(c ? { 'data-c': c } : {}), ...(h ? { 'data-h': h } : {}) }, 0]
  },
})

/** set or clear the colour (c) or highlight (h) of the selection */
export function setTint(editor: Editor, patch: { c?: Named | null; h?: Named | null }) {
  const cur = editor.getAttributes('tint') as { c?: Named | null; h?: Named | null }
  const next = { c: cur.c ?? null, h: cur.h ?? null, ...patch }
  const chain = editor.chain().focus()
  if (!next.c && !next.h) chain.unsetMark('tint').run()
  else chain.setMark('tint', next).run()
}

/** "> [!note]": a box in a named colour with its mark */
export const Callout = Node.create({
  name: 'callout',
  group: 'block',
  content: 'paragraph+',
  defining: true,
  addAttributes() {
    return { kind: { default: 'note', parseHTML: (el) => el.getAttribute('data-kind') || 'note',
                     renderHTML: (a) => ({ 'data-kind': a.kind }) } }
  },
  parseHTML() { return [{ tag: 'div[data-callout]' }] },
  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes,
      { 'data-callout': '', class: `mb-callout ${HTMLAttributes['data-kind']}` }), 0]
  },
})

/** "[[card-id]]": another card, shown by its title (DESIGN.md 93) */
export const CardRef = Node.create<{ titleOf: (id: string) => string }>({
  name: 'cardRef',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  addOptions() { return { titleOf: () => 'Untitled' } },
  addAttributes() {
    return { id: { default: null, parseHTML: (el) => el.getAttribute('data-card'),
                   renderHTML: (a) => ({ 'data-card': a.id }) } }
  },
  parseHTML() { return [{ tag: 'span[data-card]' }] },
  renderHTML({ node, HTMLAttributes }) {
    return ['span', mergeAttributes(HTMLAttributes, { class: 'card-ref in-editor' }),
            this.options.titleOf(node.attrs.id)]
  },
  renderText({ node }) { return `@${this.options.titleOf(node.attrs.id)}` },
})

/** a table carries its look: header, striped, boxed or plain */
export const CardTable = Table.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      look: { default: 'header', parseHTML: (el) => el.getAttribute('data-look') || 'header',
              renderHTML: (a) => ({ 'data-look': a.look, class: `prose-table look-${a.look}` }) },
    }
  },
})

const cellAttrs = {
  align: { default: null, parseHTML: (el: HTMLElement) => el.style.textAlign || null,
           renderHTML: (a: { align?: Align }) => (a.align ? { style: `text-align: ${a.align}` } : {}) },
  bg: { default: null, parseHTML: (el: HTMLElement) => named(el.getAttribute('data-bg')),
        renderHTML: (a: { bg?: Named | null }) => (a.bg ? { 'data-bg': a.bg, class: `bg-${a.bg}` } : {}) },
}
export const CardCell = TableCell.extend({ addAttributes() { return { ...this.parent?.(), ...cellAttrs } } })
export const CardHeader = TableHeader.extend({ addAttributes() { return { ...this.parent?.(), ...cellAttrs } } })

/** the table the caret is in, its start and the caret's column */
function hereInTable(editor: Editor) {
  const { $from } = editor.state.selection
  for (let d = $from.depth; d > 0; d--) {
    if ($from.node(d).type.name !== 'table') continue
    if ($from.depth < d + 2) return null
    const table = $from.node(d)
    const start = $from.start(d)
    const map = TableMap.get(table)
    const col = map.findCell($from.before(d + 2) - start).left
    return { table, start, map, col, pos: $from.before(d) }
  }
  return null
}

export const inTable = (editor: Editor) => !!hereInTable(editor)

/** align the whole column the caret is in */
export function alignColumn(editor: Editor, align: Align) {
  const t = hereInTable(editor)
  if (!t) return
  const tr = editor.state.tr
  for (let row = 0; row < t.map.height; row++) {
    const pos = t.map.map[row * t.map.width + t.col]
    const cell = t.table.nodeAt(pos)
    if (cell) tr.setNodeMarkup(t.start + pos, undefined, { ...cell.attrs, align })
  }
  editor.view.dispatch(tr)
  editor.commands.focus()
}

export function tableLook(editor: Editor): string | null {
  return hereInTable(editor)?.table.attrs.look ?? null
}

export function setTableLook(editor: Editor, look: string) {
  const t = hereInTable(editor)
  if (!t) return
  editor.view.dispatch(editor.state.tr.setNodeMarkup(t.pos, undefined, { ...t.table.attrs, look }))
  editor.commands.focus()
}
