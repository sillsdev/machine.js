import { describe, expect, it } from 'vitest';

import { UsfmParser } from './usfm-parser';
import { UsfmParserHandlerBase } from './usfm-parser-handler-base';
import { UsfmParserState } from './usfm-parser-state';

class TextCollector extends UsfmParserHandlerBase {
  readonly texts: string[] = [];

  override text(_state: UsfmParserState, text: string): void {
    this.texts.push(text);
  }
}

describe('UsfmParser', () => {
  it('processToken', () => {
    const usfm = `\\id MAT - Test
\\c 1
\\p
\\v 1 This is the first verse.
`;
    const parser = new UsfmParser(usfm);
    parser.processToken();
  });

  it('turns every tilde into a no-break space', () => {
    const handler = new TextCollector();
    new UsfmParser('\\p a~b~c~d', handler).processTokens();
    expect(handler.texts.join('')).toEqual('a\u00A0b\u00A0c\u00A0d');
  });
});
