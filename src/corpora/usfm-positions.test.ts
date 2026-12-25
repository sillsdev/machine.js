import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';

import { TEST_DATA_PATH } from './test-helpers';
import { UsfmParser } from './usfm-parser';
import { UsfmParserHandlerBase } from './usfm-parser-handler-base';
import { UsfmElementType, UsfmParserState } from './usfm-parser-state';
import { createUsfmStylesheet } from './usfm-stylesheet';
import { UsfmToken, UsfmTokenType } from './usfm-token';
import { UsfmPreserveWhitespaceMode, UsfmTokenizer } from './usfm-tokenizer';

// The cases are in test-data/usfm/positions-cases.json, a file shared unchanged with machine and machine.py.
const CASES = (
  JSON.parse(readFileSync(join(TEST_DATA_PATH, 'usfm', 'positions-cases.json'), 'utf8')) as {
    cases: { id: string; usfm: string; tokens?: [number, number][]; textPieces?: [number, number][] }[];
  }
).cases;

// A milestone with no closing \* is read as text that starts with its marker; a space is added after the marker
function isUnclosedMilestone(token: UsfmToken, source: string): boolean {
  return source.startsWith('\\') && token.text!.startsWith('\\');
}

// Converting a legacy figure moves the caption to the "alt" attribute and gives the text token another field
function isLegacyFigure(tokens: readonly UsfmToken[], token: UsfmToken, source: string): boolean {
  const index = tokens.indexOf(token);
  return tokens
    .slice(index + 1, index + 2)
    .some((t) => t.type === UsfmTokenType.Attribute && t.getAttribute('alt') === source.trim());
}

describe('UsfmTokenizer positions', () => {
  it('excuses only the caption of a converted figure from matching its source', async () => {
    const usfm = '\\p \\fig a|b|c|d|e|f|g|h\\fig* after';
    const tokens = new UsfmTokenizer(await createUsfmStylesheet()).tokenize(usfm, true);
    const excused = tokens.filter(
      (t) => t.type === UsfmTokenType.Text && isLegacyFigure(tokens, t, usfm.substring(t.offset, t.endOffset)),
    );
    expect(excused.map((t) => t.text)).toEqual([' f']);
  });

  it.each(CASES.map((c) => [c.id, c.usfm]))('tokens point at their source: %s', async (_id, usfm) => {
    const tokenizer = new UsfmTokenizer(await createUsfmStylesheet());
    for (const preserve of [true, false]) {
      const tokens = tokenizer.tokenize(usfm, preserve);
      let previousEnd = 0;
      for (const token of tokens) {
        expect(token.offset).toBeGreaterThanOrEqual(previousEnd);
        expect(token.endOffset).toBeGreaterThanOrEqual(token.offset);
        expect(token.endOffset).toBeLessThanOrEqual(usfm.length);
        const source = usfm.substring(token.offset, token.endOffset);
        if (token.type === UsfmTokenType.Text) {
          if (
            preserve &&
            source.length > 0 &&
            !isUnclosedMilestone(token, source) &&
            !isLegacyFigure(tokens, token, source)
          ) {
            expect(token.text).toEqual(source);
          }
        } else if (token.type === UsfmTokenType.Attribute) {
          expect(source.startsWith('|')).toBe(true);
        } else {
          expect(source.startsWith('\\')).toBe(true);
        }
        previousEnd = token.endOffset;
      }

      if (preserve) {
        // Every character of the source belongs to exactly one token
        let covered = 0;
        for (const token of tokens) {
          expect(token.offset).toEqual(covered);
          covered = token.endOffset;
        }
        expect(covered).toEqual(usfm.length);
      }
    }
  });

  it.each(CASES.map((c) => [c.id, c.usfm]))('parser text points at its source: %s', async (_id, usfm) => {
    const handler = new RecordingHandler(usfm);
    new UsfmParser(usfm, handler, await createUsfmStylesheet(), undefined, true).processTokens();
    expect(handler.problems).toEqual([]);
  });

  it.each(CASES.filter((c) => c.tokens != null).map((c) => [c.id, c]))(
    'positions match the shared ranges: %s',
    async (_id, c) => {
      const stylesheet = await createUsfmStylesheet();
      const tokens = new UsfmTokenizer(stylesheet).tokenize(c.usfm, true);
      expect(tokens.map((t) => [t.offset, t.endOffset])).toEqual(c.tokens);
      const handler = new RecordingHandler(c.usfm);
      new UsfmParser(c.usfm, handler, stylesheet, undefined, true).processTokens();
      expect(handler.pieces.map((p) => [p[1], p[2]])).toEqual(c.textPieces);
    },
  );

  it.each(CASES.map((c) => [c.id, c.usfm]))(
    'cut at a marker gives the same text and positions: %s',
    async (_id, usfm) => {
      const stylesheet = await createUsfmStylesheet();
      const parse = (text: string): RecordingHandler => {
        const handler = new RecordingHandler(text);
        new UsfmParser(text, handler, stylesheet, undefined, true).processTokens();
        return handler;
      };
      const whole = parse(usfm);
      for (const cut of whole.cuts) {
        const before = parse(usfm.substring(0, cut));
        const after = parse(usfm.substring(cut));
        // The caller adds the offset of the cut to what the parser reports for the part it was given
        const joined = [
          ...before.pieces,
          ...after.pieces.map((p): [string, number, number] => [p[0], p[1] + cut, p[2] + cut]),
        ];
        expect(joined, `cut at ${cut.toString()}`).toEqual(whole.pieces);
      }
    },
  );

  it('an unclosed milestone is read as text one character longer than its range', async () => {
    const usfm = '\\p a\\ts-e\r\nb';
    const tokenizer = new UsfmTokenizer(await createUsfmStylesheet());
    const tokens = tokenizer.tokenize(usfm, true);
    const text = tokens.find((t) => t.type === UsfmTokenType.Text && t.text!.startsWith('\\ts-e'))!;
    expect(usfm.substring(text.offset, text.endOffset)).not.toEqual(text.text);
    expect(text.endOffset).toEqual(usfm.length);
  });

  it('every piece of an unclosed milestone that has a space added and an optional break gets the whole range', async () => {
    const usfm = '\\p a\\ts-e\nb//c';
    const handler = new RecordingHandler(usfm);
    new UsfmParser(usfm, handler, await createUsfmStylesheet(), undefined, true).processTokens();
    // The first piece is the text before the milestone
    const pieces = handler.pieces.slice(1);
    expect(pieces.length).toBeGreaterThan(1);
    expect(new Set(pieces.map(([, start, end]) => `${start.toString()}-${end.toString()}`)).size).toEqual(1);
    expect(pieces.some(([text]) => text === '//')).toBe(true);
  });

  it('text before the attributes of a milestone leaves the attributes in no token', async () => {
    const usfm = '\\ts-s a|b\\*';
    const tokenizer = new UsfmTokenizer(await createUsfmStylesheet());
    const tokens = tokenizer.tokenize(usfm, true);
    const bar = usfm.indexOf('|');
    expect(tokens.some((t) => t.offset <= bar && bar < t.endOffset)).toBe(false);
  });

  it('state column number stays at the start of the token while text is handed over', async () => {
    const columns: number[] = [];
    class ColumnHandler extends UsfmParserHandlerBase {
      override text(state: UsfmParserState): void {
        columns.push(state.columnNumber);
      }
      override optBreak(state: UsfmParserState): void {
        columns.push(state.columnNumber);
      }
    }
    new UsfmParser('\\p one//two//three', new ColumnHandler(), await createUsfmStylesheet()).processTokens();
    expect(columns).toEqual([4, 4, 4, 4, 4]);
  });

  it('text offsets are reset outside text and optBreak', async () => {
    const usfm = '\\p \\v 1 \\nd a//b\\nd*\\v 2';
    const handler = new RecordingHandler(usfm);
    new UsfmParser(usfm, handler, await createUsfmStylesheet(), undefined, true).processTokens();
    expect(handler.outsideTextOffsets.length).toBeGreaterThan(0);
    for (const offsets of handler.outsideTextOffsets) {
      expect(offsets).toEqual([-1, -1]);
    }
  });

  it('parser text with no-break space and optional breaks', async () => {
    const usfm = '\\p a~b//c';
    const handler = new RecordingHandler(usfm);
    new UsfmParser(usfm, handler, await createUsfmStylesheet(), undefined, true).processTokens();
    expect(handler.pieces).toEqual([
      [' a\u00A0b', 2, 6],
      ['//', 6, 8],
      ['c', 8, 9],
    ]);
  });

  it('text without preserved whitespace keeps its source range', async () => {
    const usfm = '\\p one   two\r\n  three';
    const tokenizer = new UsfmTokenizer(await createUsfmStylesheet());
    const tokens = tokenizer.tokenize(usfm, UsfmPreserveWhitespaceMode.None);
    expect(tokens[1].text).toEqual('one two three');
    expect([tokens[1].offset, tokens[1].endOffset]).toEqual([3, usfm.length]);
  });

  it('text without preserved whitespace whose collapsed length matches via an added trailing space uses the whole range for optional breaks', async () => {
    const usfm = '\\p a  b//c\\p d';
    const stylesheet = await createUsfmStylesheet();
    const tokens = new UsfmTokenizer(stylesheet).tokenize(usfm, false);
    expect(tokens[1].text).toEqual('a b//c ');
    expect(tokens[1].endOffset - tokens[1].offset).toEqual(tokens[1].text!.length);

    const handler = new RecordingHandler(usfm);
    new UsfmParser(usfm, handler, stylesheet, undefined, false).processTokens();
    expect(handler.pieces).toEqual([
      ['a b', 3, 10],
      ['//', 3, 10],
      ['c', 3, 10],
      ['d', 13, 14],
    ]);
  });

  it('legacy figure with same-length replacement caption containing // gets the whole token range', async () => {
    const usfm = '\\p \\fig 12345|s|z|l|c|a//bc|r|\\fig*';
    const stylesheet = await createUsfmStylesheet();
    const handler = new RecordingHandler(usfm);
    new UsfmParser(usfm, handler, stylesheet, undefined, true).processTokens();
    expect(handler.pieces.slice(1)).toEqual([
      [' a', 7, 13],
      ['//', 7, 13],
      ['bc', 7, 13],
    ]);
  });

  it('edited token text with same length containing // gets the whole token range', async () => {
    const usfm = '\\v 1 12345';
    const stylesheet = await createUsfmStylesheet();
    const tokens = new UsfmTokenizer(stylesheet).tokenize(usfm, true);
    const textToken = tokens.find((t) => t.type === UsfmTokenType.Text)!;
    expect(textToken.text).toEqual(' 12345');
    textToken.text = ' a//bc';
    const handler = new RecordingHandler(usfm);
    new UsfmParser(tokens, handler, stylesheet, undefined, true).processTokens();
    expect(handler.pieces).toEqual([
      [' a', 4, 10],
      ['//', 4, 10],
      ['bc', 4, 10],
    ]);
  });

  it('unclosed milestone with tab replaced by space and containing // gets the whole token range', async () => {
    const usfm = '\\ts-e\tb//c';
    const stylesheet = await createUsfmStylesheet();
    const tokens = new UsfmTokenizer(stylesheet).tokenize(usfm, false);
    expect(tokens[0].text).toEqual('\\ts-e b//c');
    expect(tokens[0].endOffset - tokens[0].offset).toEqual(tokens[0].text!.length);

    const handler = new RecordingHandler(usfm);
    new UsfmParser(tokens, handler, stylesheet, undefined, false).processTokens();
    expect(handler.pieces).toEqual([
      ['\\ts-e b', 0, 10],
      ['//', 0, 10],
      ['c', 0, 10],
    ]);
  });

  it('unmodified // text with preserveWhitespace = false slices per piece', async () => {
    const usfm = '\\v 1 a//b';
    const stylesheet = await createUsfmStylesheet();
    const handler = new RecordingHandler(usfm);
    new UsfmParser(usfm, handler, stylesheet, undefined, false).processTokens();
    expect(handler.pieces).toEqual([
      ['a', 5, 6],
      ['//', 6, 8],
      ['b', 8, 9],
    ]);
  });
});

class RecordingHandler extends UsfmParserHandlerBase {
  readonly pieces: [string, number, number][] = [];
  readonly problems: string[] = [];
  readonly cuts: number[] = [];
  readonly outsideTextOffsets: [number, number][] = [];

  constructor(private readonly usfm: string) {
    super();
  }

  override startPara(state: UsfmParserState): void {
    this.outsideTextOffsets.push([state.textOffset, state.textEndOffset]);
  }

  override verse(state: UsfmParserState): void {
    this.outsideTextOffsets.push([state.textOffset, state.textEndOffset]);
  }

  override endChar(state: UsfmParserState): void {
    this.outsideTextOffsets.push([state.textOffset, state.textEndOffset]);
  }

  override gotMarker(state: UsfmParserState): void {
    // A paragraph, chapter or book marker with no note or character style open
    const type = state.token?.type;
    if (
      (type === UsfmTokenType.Paragraph || type === UsfmTokenType.Chapter || type === UsfmTokenType.Book) &&
      !state.stack.some((e) => e.type === UsfmElementType.Note || e.type === UsfmElementType.Char)
    ) {
      this.cuts.push(state.token!.offset);
    }
  }

  override text(state: UsfmParserState, text: string): void {
    this.pieces.push([text, state.textOffset, state.textEndOffset]);
    const source = state.textOffset >= 0 ? this.usfm.substring(state.textOffset, state.textEndOffset) : undefined;
    const legacyFigure = state.charTag?.marker === 'fig';
    if (source == null || (source.replace(/~/g, '\u00A0') !== text && !legacyFigure)) {
      this.problems.push(
        `text '${text}' at ${state.textOffset.toString()}-${state.textEndOffset.toString()} is '${source ?? ''}'`,
      );
    }
  }

  override optBreak(state: UsfmParserState): void {
    this.pieces.push(['//', state.textOffset, state.textEndOffset]);
    if (this.usfm.substring(state.textOffset, state.textEndOffset) !== '//') {
      this.problems.push(`optbreak at ${state.textOffset.toString()}-${state.textEndOffset.toString()}`);
    }
  }
}
