const P = (d: string, extra?: Record<string, any>) => ({ d, ...extra })

const PATHS: Record<string, ReturnType<typeof P>[]> = {
  plus: [P('M8 3.5v9M3.5 8h9')],
  check: [P('M3.5 8.5l3 3 6-7')],
  folder: [P('M2.5 4.5a1 1 0 0 1 1-1h3l1.5 1.5h4.5a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1z')],
  // a magic wand: fix spelling and grammar
  wand: [P('M3 13l7.5-7.5'), P('M9.5 4.5l2 2'), P('M12 2.5v1.6M12.8 3.3h-1.6M14 6.5v1.2M14.6 7.1h-1.2M7 2v1.2M7.6 2.6H6.4')],
  // an open book: Explain more
  explain: [P('M8 4.6C6.6 3.6 4.6 3.3 2.5 3.6v8.6c2.1-.3 4.1 0 5.5 1 1.4-1 3.4-1.3 5.5-1V3.6c-2.1-.3-4.1 0-5.5 1Z'), P('M8 4.6v8.6')],
  // the ankh: the chat bar, as for the experts
  ankh: [P('M8 7.3C6.2 6.1 5.5 5 5.5 3.9 5.5 2.5 6.6 1.5 8 1.5s2.5 1 2.5 2.4c0 1.1-.7 2.2-2.5 3.4Z'),
         P('M3.8 8.4h8.4'), P('M8 7.3v7.2')],
  // the experts' signs, as their monuments (DESIGN.md 40, 99)
  obelisk: [P('M6 12.5 6.7 4.2 8 2l1.3 2.2.7 8.3ZM4.5 14h7')],
  pyramid: [P('M8 2.8 14 13H2ZM8 2.8 9.8 13')],
  steps: [P('M2 13h12v-3h-2.3V7H9.6V4H6.4v3H4.3v3H2Z')],
  pylon: [P('M3 13.5 3.8 3h8.4l.8 10.5M6.3 13.5V7.5h3.4v6M2.5 13.5h11')],
  mic: [P('M8 2.2a2 2 0 0 1 2 2v3.2a2 2 0 0 1-4 0V4.2a2 2 0 0 1 2-2ZM3.8 7.4a4.2 4.2 0 0 0 8.4 0M8 11.6v2.2')],
  speaker: [P('M2.8 6.4H5L8 3.9v8.2L5 9.6H2.8ZM10.2 6.1a2.8 2.8 0 0 1 0 3.8M12 4.4a5.2 5.2 0 0 1 0 7.2')],
  // the chat panel along the left edge, or back in the middle
  'dock-left': [P('M2.5 3.5h11v9h-11z'), P('M6.5 3.5v9')],
  'dock-center': [P('M2.5 3.5h11v9h-11z'), P('M5.5 6.5h5v3h-5z')],
  bulb: [P('M6.2 12.3h3.6M6.7 14h2.6'), P('M8 2.4a3.8 3.8 0 0 0-2.3 6.8c.5.4.8.9.8 1.5v.2h3v-.2c0-.6.3-1.1.8-1.5A3.8 3.8 0 0 0 8 2.4Z')],
  trash: [P('M3 4.5h10M6.5 4.5V3h3v1.5M5 4.5l.6 8.2a1 1 0 0 0 1 .8h2.8a1 1 0 0 0 1-.8L11 4.5')],
  branch: [P('M4 4v3.5a2 2 0 0 0 2 2h6'), P('M9.5 7l2.5 2.5-2.5 2.5')],
  enter: [P('M6 3.5h4.5A1.5 1.5 0 0 1 12 5v6a1.5 1.5 0 0 1-1.5 1.5H6'), P('M3.5 8h5M6.5 6l2 2-2 2')],
  up: [P('M4 10l4-4 4 4')],
  down: [P('M4 6l4 4 4 4'.replace('4 4 4 4', '4 4 4-4'))],
  search: [P('M7.2 11.4a4.2 4.2 0 1 0 0-8.4 4.2 4.2 0 0 0 0 8.4ZM10.4 10.4 13.5 13.5')],
  upload: [P('M8 11V3.5M5 6l3-3 3 3'), P('M3 11.5v1A1.5 1.5 0 0 0 4.5 14h7a1.5 1.5 0 0 0 1.5-1.5v-1')],
  download: [P('M8 3v7.5M5 8l3 3 3-3'), P('M3 12.5v.5A1.5 1.5 0 0 0 4.5 14.5h7A1.5 1.5 0 0 0 13 13v-.5')],
  palette: [P('M8 13.5a5.5 5.5 0 1 1 5.5-5.5c0 1.4-1.2 2-2.2 2H10a1.2 1.2 0 0 0-.9 2c.3.4.2 1.5-1.1 1.5Z'), P('M5.6 6.4h.01M8 5h.01M10.4 6.6h.01')],
  grid: [P('M2.5 2.5h4.2v4.2H2.5zM9.3 2.5h4.2v4.2H9.3zM2.5 9.3h4.2v4.2H2.5zM9.3 9.3h4.2v4.2H9.3z')],
  fit: [P('M3 6V3.5h2.5M13 6V3.5h-2.5M3 10v2.5h2.5M13 10v2.5h-2.5')],
  // a table: Make a table under an answer (DESIGN.md 85)
  table: [P('M2.5 3.5h11v9h-11zM2.5 6.5h11M2.5 9.5h11M6.5 3.5v9')],
  // a speech bubble: Ask your board
  ask: [P('M3 4.5A1.5 1.5 0 0 1 4.5 3h7A1.5 1.5 0 0 1 13 4.5v5A1.5 1.5 0 0 1 11.5 11H7l-3 2.5V11h0A1 1 0 0 1 3 10z')],
  // a bubble with a plus: add this card to what the model reads
  askAdd: [P('M3 4.5A1.5 1.5 0 0 1 4.5 3h7A1.5 1.5 0 0 1 13 4.5v5A1.5 1.5 0 0 1 11.5 11H7l-3 2.5V11h0A1 1 0 0 1 3 10z'), P('M8 5v4M6 7h4')],
  send: [P('M8 12.5V3.5M4.5 7 8 3.5 11.5 7')],
  stop: [P('M5 5h6v6H5z')],
  shrink: [P('M6 3v3H3.5M10 3v3h2.5M6 13v-3H3.5M10 13v-3h2.5')],
  minus: [P('M3.5 8h9')],
  link: [P('M6.5 9.5 9.5 6.5'), P('M7.5 4.8 9 3.3a2.4 2.4 0 0 1 3.4 3.4l-1.5 1.5'), P('M8.5 11.2 7 12.7a2.4 2.4 0 0 1-3.4-3.4l1.5-1.5')],
  undo: [P('M6 5.5 3.5 8 6 10.5'), P('M3.5 8h6A3 3 0 0 1 12.5 11v.5')],
  x: [P('M4 4l8 8M12 4l-8 8')],
  back: [P('M10 3.5 5.5 8l4.5 4.5')],
  arrow: [P('M3.5 8h9M8.8 4.3 12.5 8l-3.7 3.7')],
  pen: [P('M3 13l.7-2.8L11 2.9l2.1 2.1-7.3 7.3Z')],
  // a root and two branches: the decision tree
  tree: [P('M5.5 2.5h5v3h-5zM2 10.5h4.5v3H2zM9.5 10.5H14v3H9.5z'), P('M8 5.5V8M4.2 10.5V8h7.6v2.5')],
  // one way in, two ways on: What if (DESIGN.md 98)
  fork: [P('M8 13.5V9.5M8 9.5C8 6.5 3.5 7.5 3.5 3M8 9.5c0-3 4.5-2 4.5-6.5')],
  lines: [P('M3 4.5h10M3 8h10M3 11.5h10')],
  chevron: [P('M6 4l4 4-4 4')],
  layers: [P('M8 2.5 14 6l-6 3.5L2 6l6-3.5Z'), P('M2.5 9.5 8 12.7l5.5-3.2')],
  type: [P('M4 4.5h8M8 4.5v8')],
  bullets: [P('M6.5 4h7M6.5 8h7M6.5 12h7'), P('M3.3 4h.01M3.3 8h.01M3.3 12h.01',
    {strokeWidth: 2.2})],
  numbers: [P('M6.5 4h7M6.5 8h7M6.5 12h7'),
    P('M2.4 5.6V2.9l-.9.6'), P('M1.6 7.6h1.7L1.6 9.9h1.8'), P('M1.6 11.4h1.7v1.1H2.3h1v1.1H1.6')],
  image: [P('M2.5 3.5h11v9h-11z'), P('M2.5 10.5l3-3 2.5 2.5 2-2 3.5 3.5'), P('M6 6.2h.01')],
  copy: [P('M6 6h7.5v7.5H6z'), P('M10.5 6V3.5a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1H6')],
  keys: [P('M2 4.5h12v7H2z'), P('M4.6 7h.01M7.3 7h.01M10 7h.01M12.7 7h.01M5.4 9.4h5.2',
    {strokeWidth: 1.6})],
  // three dots: more of what can be done to a card
  more: [P('M3.5 8h.01M8 8h.01M12.5 8h.01', {strokeWidth: 2.4})],
  // sparkles: the AI's actions on a card
  sparkle: [P('M7 2.5c.4 2.4 1.6 3.6 4 4-2.4.4-3.6 1.6-4 4-.4-2.4-1.6-3.6-4-4 2.4-.4 3.6-1.6 4-4Z'),
            P('M12 10v3M10.5 11.5h3')],
  // the card editor's tools (DESIGN.md 94)
  highlight: [P('M9.5 3 13 6.5 7.5 12H4v-3.5Z'), P('M3 14h10')],
  tasks: [P('M2.5 3.5h4v4h-4z'), P('M3.3 5.6l.9.9 1.6-2'), P('M8.5 5.5h5M2.5 10h4v3.5h-4zM8.5 11.7h5')],
  expand: [P('M9.5 2.5h4v4M13.5 2.5 9 7M6.5 13.5h-4v-4M2.5 13.5 7 9')],
  quote: [P('M3.5 4v8M7 5h6M7 8h6M7 11h4')],
  note: [P('M8 13.5a5.5 5.5 0 1 0 0-11 5.5 5.5 0 0 0 0 11Z'), P('M8 7.3v3.2M8 5.2h.01')],
  warning: [P('M8 2.5 14 13H2Z'), P('M8 6.5v3M8 11.2h.01')],
  code: [P('M5.5 4.5 2 8l3.5 3.5M10.5 4.5 14 8l-3.5 3.5')],
  formula: [P('M10.5 3H6l3 5-3 5h4.5')],
  'align-left': [P('M3 4h10M3 7h6M3 10h10M3 13h6')],
  'align-center': [P('M3 4h10M5 7h6M3 10h10M5 13h6')],
  'align-right': [P('M3 4h10M7 7h6M3 10h10M7 13h6')],
  external: [P('M9 3.5h3.5V7'), P('M12.5 3.5 7.5 8.5'), P('M11 9.5v2.5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h2.5')],
}

export function Icon({ name, size = 15 }: { name: keyof typeof PATHS | string; size?: number }) {
  const paths = PATHS[name] ?? []
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none"
      stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
      {paths.map((p, i) => <path key={i} {...p} />)}
    </svg>
  )
}
