import { describe, expect, it } from 'vitest'
import { fromDoc, inlineMd, toDoc } from './cardDoc'
import { blocks } from './Prose'

const round = (md: string) => fromDoc(toDoc(md))

describe('a card read into the editor and written back is unchanged', () => {
  const same = [
    'Just words.',
    'Line one\nLine two kept apart',
    'First paragraph.\n\nSecond paragraph.',
    '# Heading\n\nText under it.',
    '## Two\n\n### Three',
    '**Host:** Nigel, _Chair of ALBUM_',
    'Some `code` and ~~gone~~ and ++under++.',
    '[Chair of ALBUM]{c=pink} and [Thursday]{h=yellow} and [both]{c=blue h=green}',
    '[**bold pink**]{c=pink}',
    'See [the site](https://example.org) or https://example.org/page',
    'A formula $x^2 + y$ stays, and (p. 12) too.',
    'Names [[01ARZ3NDEKTSV4RRFFQ69G5FAV]] another card.',
    '- one\n- two\n  - nested\n  - nested two\n- three',
    '1. first\n2. second\n3. third',
    '- [ ] open\n- [x] done',
    '> a quote\n> on two lines',
    '> [!note]\n> Bring the badges.',
    '> [!tip]\n> One\n>\n> Two',
    '> [!warning]\n> Careful.',
    '```\ncode block\n  indented\n```',
    'Above\n\n---\n\nBelow',
    '| Who | From |\n| --- | --- |\n| David | Nottingham |\n| Mei | Leeds |',
    '{table=striped}\n| A | B |\n| :---: | ---: |\n| {bg=green} 1 | 2 |',
    '| Cell with \\| bar | x |\n| --- | --- |\n| y | z |',
  ]
  for (const md of same) it(JSON.stringify(md).slice(0, 60), () => expect(round(md)).toBe(md))
})

describe('the editor document', () => {
  it('nests lists by depth', () => {
    const d = toDoc('- a\n  - b\n- c')
    const list = d.content![0]
    expect(list.type).toBe('bulletList')
    expect(list.content!.length).toBe(2)
    expect(list.content![0].content![1].type).toBe('bulletList')
  })
  it('keeps a numbered list start', () => {
    expect(round('3. three\n4. four')).toBe('3. three\n4. four')
  })
  it('reads a card mark as a card, not text', () => {
    const p = toDoc('x [[01ARZ3NDEKTSV4RRFFQ69G5FAV]]').content![0]
    expect(p.content!.some((n) => n.type === 'cardRef')).toBe(true)
  })
  it('reads callouts and table looks', () => {
    expect(toDoc('> [!warning]\n> x').content![0]).toMatchObject({ type: 'callout', attrs: { kind: 'warning' } })
    const t = toDoc('{table=boxed}\n| a |\n| --- |\n| {bg=pink} b |').content![0]
    expect(t.attrs).toEqual({ look: 'boxed' })
    expect(t.content![1].content![0].attrs).toMatchObject({ bg: 'pink' })
  })
})

describe('writing marks', () => {
  const t = (text: string, ...types: string[]) =>
    ({ type: 'text', text, marks: types.map((type) => ({ type })) })
  it('opens and closes marks across words', () => {
    expect(inlineMd([t('a ', 'bold'), t('b', 'bold', 'italic'), t(' c')])).toBe('**a _b_** c')
  })
  it('puts spaces outside closing marks', () => {
    expect(inlineMd([t('under ', 'underline'), t('x')])).toBe('++under++ x')
  })
  it('uses * for italics inside a word', () => {
    expect(inlineMd([t('un'), t('real', 'italic')])).toBe('un*real*')
  })
  it('writes a bare address without brackets', () => {
    const u = 'https://example.org'
    expect(inlineMd([{ type: 'text', text: u, marks: [{ type: 'link', attrs: { href: u } }] }])).toBe(u)
  })
  it('drops a link that is not http', () => {
    expect(inlineMd([{ type: 'text', text: 'x', marks: [{ type: 'link', attrs: { href: 'javascript:1' } }] }])).toBe('x')
  })
  it('writes a tint around a link', () => {
    const md = inlineMd([{ type: 'text', text: 'w', marks: [
      { type: 'link', attrs: { href: 'https://a.b' } }, { type: 'tint', attrs: { c: 'pink', h: null } }] }])
    expect(md).toBe('[[w](https://a.b)]{c=pink}')
    expect(round(md)).toBe(md)
  })
})

describe('Prose reads the new marks', () => {
  it('reads a callout', () => {
    expect(blocks('> [!NOTE]\n> hi', true)[0]).toMatchObject({ k: 'quote', callout: 'note', text: 'hi' })
  })
  it('does not take C++ for underline', () => {
    expect(round('C++ and C++')).toBe('C++ and C++')
    expect(toDoc('C++ and C++').content![0].content).toEqual([{ type: 'text', text: 'C++ and C++' }])
  })
  it('reads table alignment', () => {
    expect(blocks('| a | b |\n| :--: | --: |\n| 1 | 2 |')[0]).toMatchObject({ align: ['center', 'right'] })
  })
})
