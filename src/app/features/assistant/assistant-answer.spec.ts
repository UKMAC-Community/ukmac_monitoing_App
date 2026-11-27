import { answerBlocks, type Line, type Piece } from './assistant-answer';

const text = (pieces: Piece[]) => pieces.map((piece) => piece.words.map((word) => word.text).join('')).join('');
const lineText = (line: Line) => (line.lead ? `${text([line.lead])}: ` : '') + text(line.rest);

describe('the answer, laid out', () => {
  it('turns "- " lines into one list, the plot in front set apart, with no gap from the blank line', () => {
    const answer = 'On 19/11/2026, the following events occurred:\n\n- PLOT A1: Harvested chili type ripe, yield 44.4\n- PLOT A2: Harvested chili type ripe, yield 40.6';
    const { blocks } = answerBlocks(answer);
    expect(blocks.map((block) => block.kind)).toEqual(['p', 'ul']);
    const intro = blocks[0];
    if (intro.kind !== 'p') throw new Error();
    // A sentence that only ends with a colon has no label.
    expect(intro.line.lead).toBeNull();
    const list = blocks[1];
    if (list.kind !== 'ul') throw new Error();
    expect(list.leads).toBe(true);
    expect(list.items).toHaveLength(2);
    expect(text([list.items[0].lead!])).toBe('PLOT A1');
    expect(text(list.items[0].rest)).toBe('Harvested chili type ripe, yield 44.4');
    expect(list.items[0].rest[0].words.at(-1)).toEqual({ text: '44.4', num: true });
  });

  it('keeps one list across blank lines, and numbered items as a numbered list', () => {
    const { blocks } = answerBlocks('1. Zone A: 55\n\n2. Zone B: 55\nThat is all.');
    expect(blocks.map((block) => block.kind)).toEqual(['ol', 'p']);
  });

  it('shows a list as two columns only when most of its items have a label', () => {
    const [few] = answerBlocks('- Pruned the top shoots\n- Irrigated for 2 h\n- Note: dry soil').blocks;
    const [most] = answerBlocks('- A1: 44.4\n- A2: 40.6\n- and one more').blocks;
    expect(few.kind === 'ul' && few.leads).toBe(false);
    expect(most.kind === 'ul' && most.leads).toBe(true);
  });

  it('does not take the start of a sentence for a label', () => {
    for (const sentence of ['There are 165 plots in total: Zone A has 55, Zone B has 55.', 'Yes, on 12 Nov: the plot was pruned.']) {
      const [block] = answerBlocks(sentence).blocks;
      if (block.kind !== 'p') throw new Error();
      expect(block.line.lead).toBeNull();
      expect(lineText(block.line)).toBe(sentence);
    }
  });

  it('makes **bold** bold and counts every word once, in order', () => {
    const answer = answerBlocks('The **highest** yield was A8.\n- B11: 2.83');
    expect(answer.words).toBe(7);
    const [first, list] = answer.blocks;
    if (first.kind !== 'p' || list.kind !== 'ul') throw new Error();
    expect(first.line.rest.map((piece) => piece.bold)).toEqual([false, true, false]);
    expect(first.line.rest.map((piece) => piece.from)).toEqual([0, 1, 2]);
    expect(list.items[0].lead!.from).toBe(5);
  });
});
