/** A card's text between Markdown and the editor (DESIGN.md 94).
 *
 *  A card keeps Markdown: search, citations, @ references, backups and the
 *  model all read it. The editor works on a ProseMirror document. Both
 *  directions go through the card's own reading of Markdown (`blocks`,
 *  `INLINE` in Prose.tsx), so what the editor shows is what the card shows,
 *  and a text read in and written out unchanged comes back the same.
 *
 *  Anything the editor has no node for - formulas, page citations, a number
 *  Double check marked - stays as the text it was.
 */
import { blocks, INLINE, SPAN_PARTS, spanAttrs, type Align, type Block, type Callout,
         type Named, type TableLook } from './Prose'
import { texOf } from './Math'

export type PMMark = { type: string; attrs?: Record<string, unknown> }
export type PMNode = {
  type: string
  attrs?: Record<string, unknown>
  content?: PMNode[]
  text?: string
  marks?: PMMark[]
}

// ------------------------------------------------------------ reading -- //

const CARD_ID = /^\[\[([0-9A-Za-z]{26})\]\]$/
const MD_LINK = /^\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)$/
const TASK = /^\[([ xX])\]\s+/

function withMark(marks: PMMark[], m: PMMark): PMMark[] {
  return [...marks.filter((x) => x.type !== m.type), m]
}

/** one line of text as inline nodes */
export function inlineNodes(text: string, marks: PMMark[] = []): PMNode[] {
  const out: PMNode[] = []
  const put = (t: string, ms: PMMark[]) => {
    if (!t) return
    out.push(ms.length ? { type: 'text', text: t, marks: ms } : { type: 'text', text: t })
  }
  text.split(INLINE).forEach((piece, j) => {
    if (!piece) return
    if (!(j % 2)) { put(piece, marks); return }
    // kept as written: formulas, page citations, checked numbers
    if (texOf(piece) || piece.startsWith('⟦') || /^\((?:p|pp)\./.test(piece)) { put(piece, marks); return }
    const id = piece.match(CARD_ID)
    if (id) { out.push({ type: 'cardRef', attrs: { id: id[1] } }); return }
    if (piece.startsWith('[[')) { put(piece, marks); return }
    const sp = piece.match(SPAN_PARTS)
    if (sp) {
      const { c, h } = spanAttrs(sp[2])
      out.push(...inlineNodes(sp[1], c || h ? withMark(marks, { type: 'tint', attrs: { c, h } }) : marks))
      return
    }
    const md = piece.match(MD_LINK)
    if (md) { out.push(...inlineNodes(md[1], withMark(marks, { type: 'link', attrs: { href: md[2] } }))); return }
    if (/^https?:\/\//.test(piece)) { put(piece, withMark(marks, { type: 'link', attrs: { href: piece } })); return }
    const wrap = (n: number, type: string) => out.push(...inlineNodes(piece.slice(n, -n), withMark(marks, { type })))
    if (/^\+\+[\s\S]+\+\+$/.test(piece)) return wrap(2, 'underline')
    if (/^~~.+~~$/.test(piece)) return wrap(2, 'strike')
    if (/^(\*\*|__).+\1$/.test(piece)) return wrap(2, 'bold')
    if (/^`.+`$/.test(piece)) { put(piece.slice(1, -1), withMark(marks, { type: 'code' })); return }
    if (/^([*_]).+\1$/.test(piece)) return wrap(1, 'italic')
    put(piece, marks)
  })
  return out
}

/** lines kept apart by hard breaks, as a card keeps its line breaks */
function lineNodes(text: string): PMNode[] {
  const out: PMNode[] = []
  text.split('\n').forEach((line, i) => {
    if (i) out.push({ type: 'hardBreak' })
    out.push(...inlineNodes(line))
  })
  return out
}

const para = (text: string): PMNode => {
  const content = lineNodes(text)
  return content.length ? { type: 'paragraph', content } : { type: 'paragraph' }
}

type Li = Extract<Block, { k: 'li' }>
type ListKind = 'bulletList' | 'orderedList' | 'taskList'
const kindOf = (b: Li): ListKind => TASK.test(b.text) ? 'taskList' : b.mark ? 'orderedList' : 'bulletList'

/** a run of list items, with their depths, as nested lists */
function lists(items: Li[]): PMNode[] {
  const out: PMNode[] = []
  let i = 0
  const level = (depth: number, into: PMNode[]) => {
    while (i < items.length && items[i].depth >= depth) {
      const kind = kindOf(items[i])
      const list: PMNode = { type: kind, content: [] }
      if (kind === 'orderedList') {
        const start = parseInt(items[i].mark ?? '1', 10)
        if (start !== 1) list.attrs = { start }
      }
      into.push(list)
      while (i < items.length && items[i].depth === depth && kindOf(items[i]) === kind) {
        const b = items[i++]
        const task = b.text.match(TASK)
        const item: PMNode = kind === 'taskList'
          ? { type: 'taskItem', attrs: { checked: !!task && task[1] !== ' ' },
              content: [para(task ? b.text.slice(task[0].length) : b.text)] }
          : { type: 'listItem', content: [para(b.text)] }
        list.content!.push(item)
        // deeper items belong to this one
        if (i < items.length && items[i].depth > depth) level(items[i].depth, item.content!)
      }
      if (i < items.length && items[i].depth > depth) continue
    }
  }
  while (i < items.length) level(items[i].depth, out)
  return out
}

/** a card's Markdown as an editor document */
export function toDoc(md: string): PMNode {
  const content: PMNode[] = []
  const bs = blocks(md, true)
  for (let i = 0; i < bs.length; i++) {
    const b = bs[i]
    switch (b.k) {
      case 'h': content.push({ type: 'heading', attrs: { level: Math.min(b.level, 3) }, content: inlineNodes(b.text) }); break
      case 'p': content.push(para(b.text)); break
      case 'li': {
        const run: Li[] = []
        for (; i < bs.length && bs[i].k === 'li'; i++) run.push(bs[i] as Li)
        i--
        content.push(...lists(run))
        break
      }
      case 'quote': {
        const ps = b.text.split(/\n\s*\n/).map(para)
        content.push(b.callout ? { type: 'callout', attrs: { kind: b.callout }, content: ps }
                               : { type: 'blockquote', content: ps })
        break
      }
      case 'code': content.push(b.text ? { type: 'codeBlock', content: [{ type: 'text', text: b.text }] } : { type: 'codeBlock' }); break
      case 'hr': content.push({ type: 'horizontalRule' }); break
      case 'table': {
        const width = Math.max(...b.rows.map((r) => r.length))
        content.push({
          type: 'table', attrs: { look: b.look ?? 'header' },
          content: b.rows.map((r, ri) => ({
            type: 'tableRow',
            content: Array.from({ length: width }, (_, ci) => ({
              type: ri === 0 ? 'tableHeader' : 'tableCell',
              attrs: { align: b.align[ci] ?? null, bg: b.bg[ri]?.[ci] ?? null },
              content: [para(r[ci] ?? '')],
            })),
          })),
        })
        break
      }
    }
  }
  return { type: 'doc', content: content.length ? content : [{ type: 'paragraph' }] }
}

// ------------------------------------------------------------ writing -- //

/** outermost first: a colour may hold a link, a link bold words, and so on */
const ORDER = ['tint', 'link', 'bold', 'italic', 'underline', 'strike', 'code']

const sameMark = (a: PMMark, b: PMMark) =>
  a.type === b.type && JSON.stringify(a.attrs ?? {}) === JSON.stringify(b.attrs ?? {})

function opener(m: PMMark, before: string): string {
  switch (m.type) {
    case 'tint': case 'link': return '['
    case 'bold': return '**'
    // "_" reads as italics only away from a word; inside one, "*"
    case 'italic': return /\w$/.test(before) ? '*' : '_'
    case 'underline': return '++'
    case 'strike': return '~~'
    case 'code': return '`'
  }
  return ''
}

function closer(m: PMMark, open: string): string {
  switch (m.type) {
    case 'tint': {
      const { c, h } = (m.attrs ?? {}) as { c?: Named | null; h?: Named | null }
      return `]{${[c ? `c=${c}` : '', h ? `h=${h}` : ''].filter(Boolean).join(' ')}}`
    }
    case 'link': return `](${(m.attrs as { href: string }).href})`
    case 'italic': return open
    default: return opener(m, '')
  }
}

/** Can this mark be written around these words so that it reads back? */
function writable(m: PMMark): boolean {
  if (m.type === 'link') return /^https?:\/\//.test(String((m.attrs ?? {}).href ?? ''))
  if (m.type === 'tint') { const a = (m.attrs ?? {}) as Record<string, unknown>; return !!(a.c || a.h) }
  return ORDER.includes(m.type)
}

/** inline nodes as one line of Markdown, marks opened and closed in order */
export function inlineMd(nodes: PMNode[] = [], breaks = '\n'): string {
  let out = ''
  const open: { m: PMMark; s: string }[] = []
  // spaces before a closing mark go after it: "++x ++" would not read back
  const closeTo = (n: number) => {
    while (open.length > n) {
      const o = open.pop()!
      const ws = out.match(/\s*$/)![0]
      out = out.slice(0, out.length - ws.length) + closer(o.m, o.s) + ws
    }
  }
  for (const node of nodes) {
    if (node.type === 'hardBreak') { closeTo(0); out += breaks; continue }
    if (node.type === 'cardRef') { closeTo(0); out += `[[${node.attrs?.id}]]`; continue }
    if (node.type !== 'text' || !node.text) continue
    let text = node.text
    let want = (node.marks ?? []).filter(writable)
      .sort((a, b) => ORDER.indexOf(a.type) - ORDER.indexOf(b.type))
    // code holds no backtick; a bare address shown as itself needs no brackets
    if (want.some((m) => m.type === 'code') && text.includes('`')) want = want.filter((m) => m.type !== 'code')
    const link = want.find((m) => m.type === 'link')
    const bare = !!link && (link.attrs as { href: string }).href === text
      && !want.some((m) => m.type !== 'link' && m.type !== 'tint')
    if (bare) want = want.filter((m) => m.type !== 'link')
    // keep what is open and still wanted, close the rest
    let keep = 0
    while (keep < open.length && keep < want.length && sameMark(open[keep].m, want[keep])) keep++
    closeTo(keep)
    // words open after their leading spaces, so "_ x_" never happens
    if (want.length > keep) {
      const lead = text.match(/^\s+/)?.[0] ?? ''
      out += lead; text = text.slice(lead.length)
      for (const m of want.slice(keep)) { const s = opener(m, out); open.push({ m, s }); out += s }
    }
    out += text
  }
  closeTo(0)
  return out
}

const inlineOf = (n: PMNode, breaks = '\n') => inlineMd(n.content, breaks)

function listMd(list: PMNode, indent: string): string[] {
  const lines: string[] = []
  let num = Number(list.attrs?.start ?? 1) || 1
  for (const item of list.content ?? []) {
    const mark = list.type === 'orderedList' ? `${num++}. `
      : list.type === 'taskList' ? `- [${item.attrs?.checked ? 'x' : ' '}] ` : '- '
    const [first, ...rest] = item.content ?? []
    const text = first && first.type === 'paragraph' ? inlineOf(first, ' ') : ''
    lines.push(indent + mark + text)
    for (const sub of first && first.type === 'paragraph' ? rest : item.content ?? []) {
      if (/List$/.test(sub.type)) lines.push(...listMd(sub, indent + '  '))
      else if (sub.type === 'paragraph') { const t = inlineOf(sub, ' '); if (t) lines.push(indent + '  ' + t) }
    }
  }
  return lines
}

function cellMd(cell: PMNode): string {
  const text = (cell.content ?? []).map((p) => inlineOf(p, ' ')).join(' ').replace(/\|/g, '\\|').trim()
  const bg = cell.attrs?.bg as Named | null | undefined
  return (bg ? `{bg=${bg}} ` : '') + text
}

function tableMd(t: PMNode): string {
  const rows = t.content ?? []
  if (!rows.length) return ''
  const look = (t.attrs?.look ?? 'header') as TableLook
  const head = rows[0].content ?? []
  const width = Math.max(...rows.map((r) => r.content?.length ?? 0))
  const align: Align[] = Array.from({ length: width }, (_, ci) => (head[ci]?.attrs?.align ?? null) as Align)
  const sep = align.map((a) => a === 'center' ? ':---:' : a === 'right' ? '---:' : a === 'left' ? ':---' : '---')
  const line = (cells: string[]) => `| ${cells.join(' | ')} |`
  const out = look !== 'header' ? [`{table=${look}}`] : []
  rows.forEach((r, ri) => {
    const cells = Array.from({ length: width }, (_, ci) => (r.content?.[ci] ? cellMd(r.content[ci]) : ''))
    out.push(line(cells))
    if (ri === 0) out.push(line(sep))
  })
  return out.join('\n')
}

function blockMd(n: PMNode): string {
  switch (n.type) {
    case 'paragraph': return inlineOf(n)
    case 'heading': return '#'.repeat(Number(n.attrs?.level ?? 1)) + ' ' + inlineOf(n, ' ')
    case 'bulletList': case 'orderedList': case 'taskList': return listMd(n, '').join('\n')
    case 'blockquote': case 'callout': {
      const inner = (n.content ?? []).map(blockMd).filter((s) => s !== '').join('\n\n')
      const lines = inner.split('\n').map((l) => (l ? `> ${l}` : '>'))
      if (n.type === 'callout') lines.unshift(`> [!${(n.attrs?.kind ?? 'note') as Callout}]`)
      return lines.join('\n')
    }
    case 'codeBlock': return '```\n' + (n.content ?? []).map((t) => t.text ?? '').join('') + '\n```'
    case 'horizontalRule': return '---'
    case 'table': return tableMd(n)
  }
  return (n.content ?? []).map(blockMd).join('\n\n')
}

/** an editor document as a card's Markdown */
export function fromDoc(doc: PMNode): string {
  return (doc.content ?? []).map(blockMd).filter((s) => s.trim() !== '').join('\n\n')
}
