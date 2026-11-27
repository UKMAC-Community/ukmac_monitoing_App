/**
 * The assistant's answer, laid out to read: its "- " lines become a list, "**bold**" is bold, and a line that starts with a short
 * label ("Plot A1: harvested 44.4") has the label set apart. Every word keeps its place in the whole answer, for the word-by-word reveal.
 */

/** A word and the spaces after it; `num` when it is a number, to stand out. */
export interface Word {
  text: string;
  num: boolean;
}

/** A run of plain or bold words. `from` is the place of its first word in the whole answer. */
export interface Piece {
  bold: boolean;
  words: Word[];
  from: number;
}

/** A paragraph, heading or list item: the label in front (if it has one, without its colon), then the rest. */
export interface Line {
  lead: Piece | null;
  rest: Piece[];
}

/** A list's `leads`: most of its items have a label, so it is shown as two columns. */
export type Block = { kind: 'p' | 'h'; line: Line } | { kind: 'ul' | 'ol'; items: Line[]; leads: boolean };

export interface Answer {
  blocks: Block[];
  /** How many words in all: what comes after the answer waits for the last of them. */
  words: number;
}

const ITEM = /^(?:[-*•–]|(\d{1,2})[.)])\s+(.*)$/;
const HEAD = /^#{1,4}\s+(.*)$/;
/** A label in front of a line: a few words, a colon, then the rest ("PLOT A1: harvested…", "No plot: pesticides…"). */
const LEAD = /^([^:]{1,40}?):\s+(\S.*)$/;
const NUMBER = /^\s*[-+]?\d[\d,]*(?:\.\d+)?%?[,.;)]?\s*$/;

export function answerBlocks(answer: string): Answer {
  const blocks: Block[] = [];
  let count = 0;
  let list: Extract<Block, { kind: 'ul' | 'ol' }> | null = null;

  const piece = (text: string, bold: boolean): Piece => {
    // The space before a run (after a bold one) is kept on its first word.
    const words = (text.match(/\s*\S+\s*/g) ?? []).map((word) => ({ text: word, num: NUMBER.test(word) }));
    const made = { bold, words, from: count };
    count += words.length;
    return made;
  };
  // "**bold**" in the text: plain and bold runs in turn.
  const pieces = (text: string): Piece[] =>
    text
      .split(/\*\*(.+?)\*\*/)
      .map((part, index) => ({ part, bold: index % 2 === 1 }))
      .filter(({ part }) => part.trim())
      .map(({ part, bold }) => piece(part, bold));
  const lineOf = (text: string): Line => {
    const label = LEAD.exec(text);
    const name = label?.[1].replace(/\*\*/g, '').trim() ?? '';
    // A label is a name, not the start of a sentence ("Yes, on 12 Nov: …").
    if (label && name && name.split(/\s+/).length <= 5 && !/[,;!?]|\.\s/.test(name)) return { lead: piece(name, true), rest: pieces(label[2]) };
    return { lead: null, rest: pieces(text) };
  };

  for (const raw of answer.split(/\r?\n/)) {
    const text = raw.trim();
    // A blank line between items keeps the list going.
    if (!text) continue;
    const item = ITEM.exec(text);
    if (item) {
      const kind = item[1] ? 'ol' : 'ul';
      if (!list || list.kind !== kind) blocks.push((list = { kind, items: [], leads: false }));
      const line = lineOf(item[2]);
      list.items.push(line);
      list.leads = list.items.filter((each) => each.lead).length * 2 >= list.items.length;
      continue;
    }
    list = null;
    const head = HEAD.exec(text);
    if (head) blocks.push({ kind: 'h', line: { lead: null, rest: pieces(head[1].replace(/\*\*/g, '')) } });
    else blocks.push({ kind: 'p', line: lineOf(text) });
  }
  return { blocks, words: count };
}
