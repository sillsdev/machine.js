import { describe, expect, it } from 'vitest';

import { UsfmParser } from './usfm-parser';
import { UsfmParserHandlerBase } from './usfm-parser-handler-base';
import { createUsfmStylesheet } from './usfm-stylesheet';
import { UsfmPreserveWhitespaceMode, UsfmTokenizer } from './usfm-tokenizer';

describe('UsfmTokenizer half-typed input', () => {
  it.each([
    ['\\|\\*'],
    ['\\|'],
    ['\\p \\| x'],
    ['\\|\\c*'],
    ['\\\\'],
    ['\\ '],
    [' \\*x'],
    ['\t\\*'],
    ['\n|\\*'],
    ['|a\\*\\v 2'],
    ['\\|\\\\fig*'],
  ])('does not throw on %j', async (usfm) => {
    const stylesheet = await createUsfmStylesheet();
    const tokenizer = new UsfmTokenizer(stylesheet);
    for (const mode of [UsfmPreserveWhitespaceMode.None, UsfmPreserveWhitespaceMode.All]) {
      expect(() => tokenizer.tokenize(usfm, mode)).not.toThrow();
    }
    expect(() => {
      new UsfmParser(usfm, new UsfmParserHandlerBase(), stylesheet).processTokens();
    }).not.toThrow();
  });
});
