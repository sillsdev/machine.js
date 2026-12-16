import { describe, expect, it } from 'vitest';

import { createUsfmStylesheet } from './usfm-stylesheet';
import { UsfmTokenType } from './usfm-token';
import { UsfmTokenizer } from './usfm-tokenizer';

describe('UsfmToken attributes', () => {
  it('give the position of the value in the attribute text as the offset', async () => {
    const usfm = '\\p \\w word|lemma="x" strong="H1"\\w*';
    const tokens = new UsfmTokenizer(await createUsfmStylesheet()).tokenize(usfm);
    const attributes = tokens.find((t) => t.type === UsfmTokenType.Attribute)!.attributes!;
    expect(attributes.map((a) => [a.name, a.value, a.offset])).toEqual([
      ['lemma', 'x', 7],
      ['strong', 'H1', 18],
    ]);
  });
});
