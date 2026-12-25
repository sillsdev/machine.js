import { describe, expect, it } from 'vitest';

import { UsfmParser } from './usfm-parser';
import { UsfmParserHandlerBase } from './usfm-parser-handler-base';
import { UsfmParserState } from './usfm-parser-state';
import { createUsfmStylesheet } from './usfm-stylesheet';

class SidebarRecorder extends UsfmParserHandlerBase {
  readonly categories: (string | undefined)[] = [];

  override startSidebar(_state: UsfmParserState, _marker: string, category?: string): void {
    this.categories.push(category);
  }
}

describe('UsfmParser sidebars', () => {
  it('read the category from cat', async () => {
    const handler = new SidebarRecorder();
    new UsfmParser('\\esb \\cat sb\\cat*\\p text\\esbe', handler, await createUsfmStylesheet()).processTokens();
    expect(handler.categories).toEqual(['sb']);
  });
});
