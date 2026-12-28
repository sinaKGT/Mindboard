/** Where the words being read aloud stand in an answer (DESIGN.md 99).
 *
 *  The voice is given plain words: citations, markup and extra spaces taken
 *  out, and short sentences joined - but a list's dashes and numbers left in,
 *  which the page draws itself. Only letters and digits are compared, so the
 *  place is found whatever lies between the words.
 */

/** the characters that count when the two are compared */
const COUNTS = /[\p{L}\p{N}]/u
const bare = (text: string) => text.replace(/[^\p{L}\p{N}]+/gu, '')

/** Where `said` stands in `pieces` - the text of an answer in reading order:
 *  the piece and character it starts at, and where it ends. Null when it is
 *  not there, as with "Would you like to know…", which is only spoken. */
export function locate(pieces: string[], said: string):
  { from: [number, number]; to: [number, number] } | null {
  let text = ''
  const at: [number, number][] = []
  pieces.forEach((p, i) => {
    for (let c = 0; c < p.length; c++) if (COUNTS.test(p[c])) { text += p[c]; at.push([i, c]) }
  })
  // a numbered list's numbers are spoken, but are not in the page's text
  for (const want of [bare(said), bare(said.replace(/(^|\s)\d{1,3}[.)]\s+/g, ' '))]) {
    const start = want ? text.indexOf(want) : -1
    if (start < 0) continue
    const [i, c] = at[start + want.length - 1]
    // and the full stop that closes it
    const close = /^\s*[.,;:!?)\]”"']+/.exec(pieces[i].slice(c + 1))?.[0].length ?? 0
    return { from: at[start], to: [i, c + 1 + close] }
  }
  return null
}

const NAME = 'mb-spoken'
interface Registry { set(name: string, h: unknown): void; delete(name: string): void }
const registry = (): Registry | undefined => (globalThis.CSS as any)?.highlights

/** Mark the words being spoken in the answer, without touching its elements.
 *  A browser without highlights shows none, and nothing else changes. */
export function markSpoken(root: Element | null, said: string) {
  const all = registry()
  if (!all) return
  all.delete(NAME)
  if (!root || !said) return
  const nodes: Text[] = []
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, (n) =>
    (n.parentElement?.closest('button, .voice-head, .katex-mathml') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT))
  for (let n = walk.nextNode(); n; n = walk.nextNode()) nodes.push(n as Text)
  const found = locate(nodes.map((n) => n.data), said)
  if (!found) return
  const range = document.createRange()
  range.setStart(nodes[found.from[0]], found.from[1])
  range.setEnd(nodes[found.to[0]], found.to[1])
  all.set(NAME, new (globalThis as any).Highlight(range))
}
