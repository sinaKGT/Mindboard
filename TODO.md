# Mindboard — work still to do

Only what is left, in the order we plan to take it. Each item says what was
asked, what was decided, and what done looks like.
Last updated 2026-12-28 - A and B done (DESIGN.md §70-71), card AI added
(§72), Node.js in the installers and AGENTS.md (§74), card AI in a panel
with a quiz as data, soft glass cards and Beautify (§75-79); all merged into
main (PR #4); Explain more gives what it is asked for, with no "the cards
do not cover it" line (§80-81); numbers in file answers - rows kept, a
calculator and Double check (§82); the card AI panel moves (§83); card
titles in plain words (§84); Make a table under an answer (§85); Explain
more takes nothing from the board (§86); work moved from v2 to dev;
Summarise beside Add to board, scrolling while it writes, no hover text in
the chat (§87); a board answer citing no card says so (§88); Explain more
understands, plans and answers, in a file's conversation too, and page
lists are links (§89); tables with formulas keep their columns (§90);
Add to board keeps a table the answer wrote (§91); C (answers) closed by
the owner; a picture of the board holds every card when zoomed (§92);
@ in a card's text names another card and links the two (§93);
a card is written as it will look: TipTap
editor, named colours, callouts and table looks (§94); Beautify adds that
look with the words unchanged, for one card or a selection (§95);
a decision tree from a goal to a recommendation (§96), what would change it
(§97), and a window of its own with "What if" (§98);
experts and the voice in the board's chat (§99);
a README of one screen with a real picture (§100);
next: the rest of D.

---

## D. The board

- **@ links: what is left** (from §93). Breaking a card into cards drops
  its @ references (the break-down takes card marks out); a Find over the
  board (ops.py's text index) still holds the raw id, not the other card's
  title; not tried with the real model - check that answers about a card
  with a reference cite that card, not the one it names.
- **Card editor: what is left** (from §94-95). Pictures in a card's text;
  a choice of font; the format row and the selection's AI menu by keyboard
  alone; Beautify making a table from "Label: value" lines (only if the
  words stay in reading order).
- **A way to move a card out of its group.** "Move out of this group" lost its
  button with the card bar's "more" menu (§71); nothing else does it now.
  To decide: where it goes (dragging out, a key, or back on the bar).

## D2. Card AI - loose ends (from §72-79)

- **Break it into cards: a report cut off.** "When I click on break it down
  it shows..." - the rest of the sentence never came. The list-text fix
  (§77) may have been it. To do: ask what it showed, and try it on a few cards.
- **Fun fact still slips sometimes.** Without today's date and told to work
  nothing out (§78), one run in three still called a date "future" from the
  card's own words. Worth a few more runs on richer cards before deciding.

## D3. Decision tree - what is left (from §96-98)

- **Test it with the real model.** Needs about 10 GB of free memory. Four
  goals of five questions each: the questions follow the path, none repeats,
  every answer replies, the logic is sound; how long a question takes; and
  whether the check sends back too much. Done when at least 22 of 25
  questions are good - otherwise split the question and its answers into
  two steps.
  The comparison of two paths (§98) belongs to the same test: does "It
  depends on" name what really decides, and are the differences real?
- **Two windows on one board** (from §98): only a saved decision and undo are
  told to the other window. To decide whether every edit should be.
- **Experts in the chat: what is left** (from §99). An expert's answer there
  with the real model, and a person's own voice through a real microphone.
  Then decide what becomes of the black and gold Experts page: redrawn in
  the board's look, or taken away now that the chat does its work.
- **Two windows, one model** (from §99): a question to an expert stops an
  answer being written in another window, which says only "Stopped". It should
  wait its turn, as the board's questions do, or say why it stopped.
- **The interface's faint text is hard to read**: `--mb-text-faint` is about
  3:1 on white and 2.6:1 on dark, below the 4.5:1 for small text. The
  decision page does not use it.

## E. Search

- **The effect of groups on retrieval.** Measure whether a card's group
  should count when searching: e.g. the group's title added to its cards'
  text, or a hit spreading to the other cards in its group (as links do).
  Measured on the test set as in §37 (MRR, time) before adopting anything.
- **Planning for Ask your board** (from §37, §47): measure the planned
  context on the test set as §37 did, and decide whether Ask your board
  should plan the way experts do.

## F. Tools and the person

- **More work on Mindboard's tools** (sheets §65, steps §66, file chat
  §64). To decide together: which tools are missing or weak - a list to make
  before any building.
- **Knowing the person.** A local profile: name, preferences, how they like
  to be taught; Mindboard learns some of it from the conversation (shown and
  editable, never hidden) and can talk in an educator's manner that follows
  it. Stays on this computer like everything else.

## G. Installing and releasing

- **Try AGENTS.md on a clean computer** with an agent (Windows and a Mac),
  and fix what it trips on. The installers' Node.js offer has been run on
  Windows only; the Mac/Linux one in Git Bash, not on a real Mac or Linux.

---

## Later, only if needed

- **A far-out view drawn on a canvas** for huge flat levels (§35-36, §39).
  Boards in groups are already fast at 10,000 cards; only worth doing if
  huge flat levels, not groups, become how boards are used.
