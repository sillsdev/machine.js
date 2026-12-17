import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';

import { USFM_TEST_PROJECT_PATH } from './test-helpers';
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

  it('detokenize keeps the end of a milestone that a paragraph follows', async () => {
    const usfm =
      '\\id MAT - Test\r\n\\c 1\r\n\\p\r\n\\v 1 One \\qt-s |sid="a"\\*Two\\qt-e |eid="a"\\*\r\n\\p Three\r\n';
    const tokenizer = new UsfmTokenizer(await createUsfmStylesheet());
    const result = tokenizer.detokenize(tokenizer.tokenize(usfm));
    expect(result).toEqual(usfm);
  });

  it('detokenize keeps the end of a milestone that a marker directly follows', async () => {
    const tokenizer = new UsfmTokenizer(await createUsfmStylesheet());
    const result = tokenizer.detokenize(
      tokenizer.tokenize('\\id MAT\r\n\\c 1\r\n\\p\r\n\\v 1 \\qt-s |sid="a"\\*\\p x\r\n'),
    );
    expect(result).toEqual('\\id MAT\r\n\\c 1\r\n\\p\r\n\\v 1 \\qt-s |sid="a"\\*\r\n\\p x\r\n');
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
});

function readUsfm(): string {
  return readFileSync(join(USFM_TEST_PROJECT_PATH, '41MATTes.SFM'), 'utf8');
}
