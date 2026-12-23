import { mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { describe, expect, it } from 'vitest';

import { createUsfmStylesheet } from './usfm-stylesheet';
import { UsfmTextProperties, UsfmTextType } from './usfm-tag';

function writeSheet(contents: string | Uint8Array): string {
  const path = join(mkdtempSync(join(tmpdir(), 'usfm-sty-')), 'custom.sty');
  writeFileSync(path, contents);
  return path;
}

describe('UsfmStylesheet', () => {
  const nonAsciiSheet = '\\Marker zown\n\\Name versión\n\\StyleType Character\n\\TextType Other\n';

  it.each([
    ['cp1252', Buffer.from(nonAsciiSheet, 'latin1')],
    ['UTF-8 with a byte order mark', Buffer.from(`\ufeff${nonAsciiSheet}`, 'utf8')],
    ['UTF-16 little endian', Buffer.from(`\ufeff${nonAsciiSheet}`, 'utf16le')],
    ['UTF-16 big endian', Buffer.from(`\ufeff${nonAsciiSheet}`, 'utf16le').swap16()],
  ])('decodes a %s stylesheet', async (_, data) => {
    const stylesheet = await createUsfmStylesheet(writeSheet(data));

    expect(stylesheet.getTag('zown').name).toBe('versión');
  });

  it('reads values with several words from the bundled usfm.sty', async () => {
    const stylesheet = await createUsfmStylesheet();

    const word = stylesheet.getTag('w');
    expect(word.occursUnder.has('ip')).toBe(true);
    expect(word.occursUnder.has('li1')).toBe(true);
    expect(word.occursUnder.has('NEST')).toBe(true);
    expect(word.occursUnder.has('i')).toBe(false);
    expect(word.occursUnder.size).toBeGreaterThan(50);
    expect(word.textProperties & UsfmTextProperties.Vernacular).toBe(UsfmTextProperties.Vernacular);
    expect(word.textProperties & UsfmTextProperties.Publishable).toBe(UsfmTextProperties.Publishable);
    expect(word.attributes.map((a) => [a.name, a.isRequired])).toEqual([
      ['lemma', false],
      ['strong', false],
      ['srcloc', false],
    ]);
    expect(word.defaultAttributeName).toEqual('lemma');

    const figure = stylesheet.getTag('fig');
    expect(figure.attributes.map((a) => a.name)).toEqual(['src', 'size', 'ref', 'alt', 'loc', 'copy']);
    expect(figure.attributes.filter((a) => a.isRequired).map((a) => a.name)).toEqual(['src', 'size', 'ref']);
    expect(figure.defaultAttributeName).toBeUndefined();
  });

  it('reads a custom stylesheet with several words and tabs', async () => {
    const path = writeSheet(
      [
        '\\Marker zz',
        '\\Endmarker zz*',
        '\\Name zz - Test',
        '\\OccursUnder p  q\tm',
        '\\TextType TranslationNote',
        '\\TextProperties publishable\tvernacular',
        '\\StyleType Character',
        '\\Attributes a ?b ?c',
        '',
      ].join('\n'),
    );
    const stylesheet = await createUsfmStylesheet('usfm.sty', path);
    const tag = stylesheet.getTag('zz');
    expect([...tag.occursUnder]).toEqual(['p', 'q', 'm']);
    expect(tag.textType).toEqual(UsfmTextType.TranslationNote);
    expect(tag.textProperties & UsfmTextProperties.Vernacular).toBe(UsfmTextProperties.Vernacular);
    expect(tag.attributes.map((a) => a.name)).toEqual(['a', 'b', 'c']);
    expect(tag.defaultAttributeName).toEqual('a');
  });

  it('rejects an empty Attributes entry', async () => {
    const path = writeSheet('\\Marker zz\n\\StyleType Character\n\\Attributes\n');
    await expect(createUsfmStylesheet('usfm.sty', path)).rejects.toThrow('Attributes cannot be empty.');
  });
});
