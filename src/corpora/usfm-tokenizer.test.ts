import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';

import { USFM_TEST_PROJECT_PATH } from './test-helpers';
import { UsfmParser } from './usfm-parser';
import { UsfmParserHandlerBase } from './usfm-parser-handler-base';
import { UsfmParserState } from './usfm-parser-state';
import { createUsfmStylesheet } from './usfm-stylesheet';
import { UsfmTokenType } from './usfm-token';
import { UsfmPreserveWhitespaceMode, UsfmTokenizer } from './usfm-tokenizer';

describe('UsfmTokenizer', () => {
  it('tokenize', async () => {
    const usfm = readUsfm();
    const tokenizer = new UsfmTokenizer(await createUsfmStylesheet());
    const tokens = tokenizer.tokenize(usfm);
    expect(tokens.length).toEqual(236);

    expect(tokens[0].type).toEqual(UsfmTokenType.Book);
    expect(tokens[0].marker).toEqual('id');
    expect(tokens[0].data).toEqual('MAT');
    expect(tokens[0].lineNumber).toEqual(1);
    expect(tokens[0].columnNumber).toEqual(1);

    expect(tokens[37].type).toEqual(UsfmTokenType.Text);
    expect(tokens[37].text).toEqual('Chapter One ');
    expect(tokens[37].lineNumber).toEqual(10);
    expect(tokens[37].columnNumber).toEqual(4);

    expect(tokens[38].type).toEqual(UsfmTokenType.Verse);
    expect(tokens[38].marker).toEqual('v');
    expect(tokens[38].data).toEqual('1');
    expect(tokens[38].lineNumber).toEqual(11);
    expect(tokens[38].columnNumber).toEqual(1);

    expect(tokens[47].type).toEqual(UsfmTokenType.Note);
    expect(tokens[47].marker).toEqual('f');
    expect(tokens[47].data).toEqual('+');
    expect(tokens[47].lineNumber).toEqual(11);
    expect(tokens[47].columnNumber).toEqual(52);
  });

  it('detokenize', async () => {
    const usfm = readUsfm();
    const tokenizer = new UsfmTokenizer(await createUsfmStylesheet());
    const tokens = tokenizer.tokenize(usfm);
    const result = tokenizer.detokenize(tokens);
    expect(result).toEqual(usfm);
  });

  it('tokenize ending paragraph marker', async () => {
    const usfm = `\\id MAT - Test
\\c 1
\\v 1 Descriptive title\\x - \\xo 18:16 \\xt  hello world\\x*\\p`;
    const tokenizer = new UsfmTokenizer(await createUsfmStylesheet());
    const tokens = tokenizer.tokenize(usfm);
    expect(tokens.length).toEqual(13);
  });

  it('tokenize preserve text whitespace', async () => {
    const usfm = `\\id MAT - Test
\\c 1
\\p
\\v 1   In the beginning   God created the heaven and the earth. 
`;
    const tokenizer = new UsfmTokenizer(await createUsfmStylesheet());
    const tokens = tokenizer.tokenize(usfm, UsfmPreserveWhitespaceMode.TextOnly);
    expect(tokens.length).toEqual(6);
    expect(tokens[1].text).toEqual('- Test ');
    expect(tokens[5].text).toEqual('In the beginning   God created the heaven and the earth.  ');
  });

  it('does not treat a byte order mark as white space', async () => {
    const tokenizer = new UsfmTokenizer(await createUsfmStylesheet());
    // The byte order mark does not end a marker, and two of them in text are not collapsed like spaces
    expect(tokenizer.tokenize('\\p\uFEFFx')[0].marker).toEqual('p\uFEFFx');
    const tokens = tokenizer.tokenize('\\p a\uFEFF\uFEFFb c');
    expect(tokens[1].text).toEqual('a\uFEFF\uFEFFb c');
  });

  it('keeps a trailing byte order mark as part of an unknown marker', async () => {
    const stylesheet = await createUsfmStylesheet();
    const tokens = new UsfmTokenizer(stylesheet).tokenize('\\s1\uFEFF x');
    expect(tokens[0].type).toEqual(UsfmTokenType.Unknown);
    expect(tokens[0].marker).toEqual('s1\uFEFF');

    const paras: [string, boolean, boolean][] = [];
    const handler = new (class extends UsfmParserHandlerBase {
      override startPara(state: UsfmParserState, marker: string, unknown: boolean): void {
        paras.push([marker, unknown, state.isVersePara]);
      }
    })();
    new UsfmParser('\\s1\uFEFF x', handler, stylesheet).processTokens();
    expect(paras).toEqual([['s1\uFEFF', true, true]]);
  });

  it('emits trailing backslash after an unclosed milestone as a separate empty unknown marker', async () => {
    const stylesheet = await createUsfmStylesheet();
    const tokens = new UsfmTokenizer(stylesheet).tokenize('\\ts-s\\');
    expect(tokens.map((t) => [t.type, t.marker, t.text])).toEqual([
      [UsfmTokenType.Text, undefined, '\\ts-s'],
      [UsfmTokenType.Unknown, '', undefined],
    ]);
  });

  it.each(['\\p a \\ts-s\\f + \\ft note\\f* b', '\\p a \\ts-s\\v 2 b'])(
    'keeps the next marker after an unclosed milestone: %s',
    async (usfm) => {
      const tokens = new UsfmTokenizer(await createUsfmStylesheet()).tokenize(usfm);
      expect(tokens.some((t) => t.type === UsfmTokenType.Text && t.text?.trimEnd() === '\\ts-s')).toBe(true);
      expect(tokens.some((t) => t.type === UsfmTokenType.Note || t.type === UsfmTokenType.Verse)).toBe(true);
      expect(tokens.some((t) => t.text != null && (t.text.includes('\\f') || t.text.includes('\\v')))).toBe(false);
    },
  );

  it('tokenize line and column after newlines', async () => {
    const usfm = '\\id MAT\n\\c 1\n\\p\n\\v 1 abc\n  def \\w g\\w*\n\n\\v 2 x';
    const tokenizer = new UsfmTokenizer(await createUsfmStylesheet());
    const tokens = tokenizer.tokenize(usfm, true);
    // A token that starts at a newline reports column 0.
    expect(tokens.map((t) => [t.lineNumber, t.columnNumber])).toEqual([
      [1, 1],
      [1, 0],
      [2, 1],
      [2, 0],
      [3, 1],
      [3, 0],
      [4, 1],
      [4, 5],
      [5, 7],
      [5, 9],
      [5, 11],
      [5, 0],
      [7, 1],
      [7, 5],
    ]);
  });

  it('tokenize a long line without newlines in linear time', async () => {
    let usfm = '\\id GEN \\c 1 \\p ';
    for (let v = 1; usfm.length < 2_000_000; v++) {
      usfm += `\\v ${v.toString()} In the beginning God created \\w word\\w* the earth `;
    }
    const tokenizer = new UsfmTokenizer(await createUsfmStylesheet());
    const start = Date.now();
    const tokens = tokenizer.tokenize(usfm);
    const elapsed = Date.now() - start;
    expect(tokens.length).toBeGreaterThan(10000);
    expect(tokens.every((t) => t.lineNumber === 1)).toBe(true);
    // Quadratic scanning took tens of seconds here; a linear pass takes well under one.
    expect(elapsed).toBeLessThan(10000);
  });
});

function readUsfm(): string {
  return readFileSync(join(USFM_TEST_PROJECT_PATH, '41MATTes.SFM'), 'utf8');
}
