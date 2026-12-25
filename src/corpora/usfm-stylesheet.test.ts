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
  const nonBmpName = 'versión \u{1F4D6}';
  const nonBmpSheet = `\\Marker zown\n\\Name ${nonBmpName}\n\\StyleType Character\n\\TextType Other\n`;
  const cp1252Sheet = Buffer.from(
    '\\Marker zown\n\\Name versión \u0093ok\u0094 \u0080\n\\StyleType Character\n\\TextType Other\n',
    'latin1',
  );

  function encodeUtf32(text: string, littleEndian: boolean): Uint8Array {
    const codePoints: number[] = [];
    for (const ch of text) {
      codePoints.push(ch.codePointAt(0)!);
    }
    const bytes = new Uint8Array(4 + codePoints.length * 4);
    const view = new DataView(bytes.buffer);
    view.setUint32(0, 0xfeff, littleEndian);
    for (let i = 0; i < codePoints.length; i++) {
      view.setUint32(4 + i * 4, codePoints[i], littleEndian);
    }
    return bytes;
  }

  it.each([
    ['cp1252', Buffer.from(nonAsciiSheet, 'latin1'), 'versión'],
    ['cp1252-only bytes', cp1252Sheet, 'versión “ok” €'],
    ['UTF-8 without a byte order mark', Buffer.from(nonAsciiSheet, 'utf8'), 'versión'],
    ['UTF-8 with a byte order mark', Buffer.from(`\ufeff${nonAsciiSheet}`, 'utf8'), 'versión'],
    ['UTF-16 little endian', Buffer.from(`\ufeff${nonAsciiSheet}`, 'utf16le'), 'versión'],
    ['UTF-16 big endian', Buffer.from(`\ufeff${nonAsciiSheet}`, 'utf16le').swap16(), 'versión'],
    ['UTF-32 little endian', encodeUtf32(nonBmpSheet, true), nonBmpName],
    ['UTF-32 big endian', encodeUtf32(nonBmpSheet, false), nonBmpName],
  ])('decodes a %s stylesheet', async (_, data, expectedName) => {
    const stylesheet = await createUsfmStylesheet(writeSheet(data));

    expect(stylesheet.getTag('zown').name).toBe(expectedName);
  });

  it('replaces invalid UTF-32 code points and trailing truncated bytes with U+FFFD', async () => {
    const prefix = encodeUtf32('\\Marker zown\n\\Name ', true);
    const invalidUnits = new Uint8Array(10);
    const view = new DataView(invalidUnits.buffer);
    view.setUint32(0, 0xd800, true); // surrogate
    view.setUint32(4, 0x110000, true); // above U+10FFFF
    invalidUnits[8] = 0x41; // truncated 2-byte tail
    invalidUnits[9] = 0x00;

    const stylesheet = await createUsfmStylesheet(writeSheet(Buffer.concat([prefix, invalidUnits])));

    expect(stylesheet.getTag('zown').name).toBe('\uFFFD\uFFFD\uFFFD');
  });

  it('decodes all windows-1252 bytes 0x80..0x9F according to the WHATWG table', async () => {
    const highBytes = Uint8Array.from({ length: 32 }, (_, i) => 0x80 + i);
    const data = Buffer.concat([
      Buffer.from('\\Marker zown\n\\Name ', 'ascii'),
      highBytes,
      Buffer.from('\n\\StyleType Character\n\\TextType Other\n', 'ascii'),
    ]);

    const stylesheet = await createUsfmStylesheet(writeSheet(data));

    expect(stylesheet.getTag('zown').name).toBe('€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ');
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
