import { describe, expect, it, vi } from 'vitest'
import { locate } from './spoken'

vi.mock('./api', () => ({ api: {} }))
const { speakable } = await import('./experts/voice')

const words = (pieces: string[], said: string) => {
  const f = locate(pieces, said)
  if (!f) return null
  const { from: [a, x], to: [b, y] } = f
  return a === b ? pieces[a].slice(x, y) : [pieces[a].slice(x), ...pieces.slice(a + 1, b), pieces[b].slice(0, y)].join('|')
}

describe('the words being read aloud', () => {
  it('are found across the pieces of an answer, citations left out', () => {
    const page = ['Start with ', 'search', '. Sort the best few again .', 'Then write.']
    expect(words(page, 'Sort the best few again.')).toBe('Sort the best few again .')
    expect(words(page, 'Start with search. Sort the best few again.')).toBe('Start with |search|. Sort the best few again .')
    expect(words(page, 'few again. Then write.')).toBe('few again .|Then write.')
  })
  it('are found from what the voice is given', () => {
    const raw = 'Use **hybrid** search [[' + 'A'.repeat(26) + ']]. It is quick.'
    expect(words(['Use ', 'hybrid', ' search ', '. It is quick.'], speakable(raw))).toBe('Use |hybrid| search |. It is quick.')
  })
  it('are found in a list, whose dashes and numbers the page draws itself', () => {
    const page = ['It is fast. ', 'Speed notes', 'Sort the best few again. ', 'Reranking', 'Come back in 3 days.']
    expect(words(page, speakable('- Sort the best few again.\n- Come back in 3 days.'))).toBeNull()
    const plain = ['It is fast. ', 'Sort the best few again. ', 'Come back in 3 days.']
    expect(words(plain, speakable('- Sort the best few again.\n- Come back in 3 days.'))).toBe('Sort the best few again. |Come back in 3 days.')
    expect(words(plain, speakable('1. Sort the best few again.\n2. Come back in 3 days.'))).toBe('Sort the best few again. |Come back in 3 days.')
  })
  it('are not marked when they are only spoken', () => {
    expect(locate(['One.'], 'Would you like to know: more?')).toBeNull()
    expect(locate(['One.'], ' ')).toBeNull()
  })
})
