import { mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { describe, expect, it } from 'vitest';

import { UsfmAttribute } from './usfm-attribute';
import { UsfmParser } from './usfm-parser';
import { UsfmParserHandlerBase } from './usfm-parser-handler-base';
import { UsfmParserState } from './usfm-parser-state';
import { createUsfmStylesheet } from './usfm-stylesheet';
import { UsfmStyleType, UsfmTextProperties, UsfmTextType } from './usfm-tag';
import { UsfmTokenType } from './usfm-token';
import { UsfmTokenizer } from './usfm-tokenizer';

function writeSheet(contents: string | Uint8Array, fileName = 'custom.sty'): string {
  const path = join(mkdtempSync(join(tmpdir(), 'usfm-sty-')), fileName);
  writeFileSync(path, contents);
  return path;
}

const SHEETS = ['usfm.sty', 'usfm_sb.sty'];

class VerseTextCollector extends UsfmParserHandlerBase {
  readonly verses: string[] = [];

  override verse(): void {
    this.verses.push('');
  }

  override text(state: UsfmParserState, text: string): void {
    if (this.verses.length > 0 && state.isVerseText) {
      this.verses[this.verses.length - 1] += ' ' + text;
    }
  }
}

async function getVerseTexts(usfm: string, sheet = 'usfm.sty'): Promise<string[]> {
  const handler = new VerseTextCollector();
  const parser = new UsfmParser(usfm, handler, await createUsfmStylesheet(sheet));
  parser.processTokens();
  return handler.verses.map((v) => v.replace(/\s+/g, ' ').trim());
}

async function tokenize(usfm: string) {
  return new UsfmTokenizer(await createUsfmStylesheet()).tokenize(usfm);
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

  it.each(SHEETS)('reads ef, efe and ex as notes in %s', async (sheet) => {
    const stylesheet = await createUsfmStylesheet(sheet);
    for (const marker of ['ef', 'efe', 'ex']) {
      const tag = stylesheet.getTag(marker);
      expect(tag.styleType).toEqual(UsfmStyleType.Note);
      expect(tag.textType).toEqual(UsfmTextType.NoteText);
      expect(tag.endMarker).toEqual(marker + '*');
    }
  });

  it.each(SHEETS)('reads efm and cat as characters in %s', async (sheet) => {
    const stylesheet = await createUsfmStylesheet(sheet);
    for (const marker of ['efm', 'cat']) {
      const tag = stylesheet.getTag(marker);
      expect(tag.styleType).toEqual(UsfmStyleType.Character);
      expect(tag.endMarker).toEqual(marker + '*');
    }
  });

  it.each(SHEETS)('reads esb, esbe, ipc and mi1 to mi4 as paragraphs in %s', async (sheet) => {
    const stylesheet = await createUsfmStylesheet(sheet);
    for (const marker of ['esb', 'esbe', 'ipc', 'mi1', 'mi2', 'mi3', 'mi4']) {
      expect(stylesheet.getTag(marker).styleType).toEqual(UsfmStyleType.Paragraph);
    }
  });

  it('gives the centred introduction and margin paragraphs their text types', async () => {
    const stylesheet = await createUsfmStylesheet();
    expect(stylesheet.getTag('ipc').textType).toEqual(UsfmTextType.Other);
    expect(stylesheet.getTag('mi3').textType).toEqual(UsfmTextType.VerseText);
    expect(stylesheet.getTag('esb').textType).toEqual(UsfmTextType.Other);
  });

  it.each(SHEETS)('reads table cells 6 to 12 as verse text characters in %s', async (sheet) => {
    const stylesheet = await createUsfmStylesheet(sheet);
    for (const family of ['th', 'thr', 'thc', 'tc', 'tcr', 'tcc']) {
      for (let column = 6; column <= 12; column++) {
        const tag = stylesheet.getTag(`${family}${String(column)}`);
        expect(tag.styleType, `${family}${String(column)}`).toEqual(UsfmStyleType.Character);
        expect(tag.textType, `${family}${String(column)}`).toEqual(UsfmTextType.VerseText);
      }
    }
  });

  it.each(SHEETS)('reads the milestones in %s', async (sheet) => {
    const stylesheet = await createUsfmStylesheet(sheet);
    expect(stylesheet.getTag('ts').styleType).toEqual(UsfmStyleType.Milestone);
    const start = stylesheet.getTag('ts-s');
    expect(start.styleType).toEqual(UsfmStyleType.Milestone);
    expect(start.endMarker).toEqual('ts-e');
    expect(new Set(start.attributes.map((a) => a.name))).toEqual(new Set(['sid', 'eid']));
    const quote = stylesheet.getTag('qt3-s');
    expect(quote.endMarker).toEqual('qt3-e');
    expect(quote.defaultAttributeName).toEqual('who');
    expect(new Set(quote.attributes.map((a) => a.name))).toEqual(new Set(['who', 'sid', 'eid']));
  });

  it('closes extended notes explicitly', async () => {
    const tokens = await tokenize(
      '\\p \\v 1 Before \\ef + \\fr 1.1 \\ft Study text\\ef* middle \\ex - \\xo 1.1 \\xt Gen 1.2\\ex* after',
    );

    const notes = tokens.filter((t) => t.type === UsfmTokenType.Note);
    expect(notes.map((t) => t.marker)).toEqual(['ef', 'ex']);
    expect(notes.map((t) => t.endMarker)).toEqual(['ef*', 'ex*']);
    const ends = tokens.filter((t) => t.type === UsfmTokenType.End).map((t) => t.marker);
    expect(ends).toContain('ef*');
    expect(ends).toContain('ex*');
  });

  it('does not read extended note text as verse text', async () => {
    const verses = await getVerseTexts(
      [
        '\\id MAT - Test',
        '\\c 1',
        '\\p',
        '\\v 1 Before \\ef + \\fr 1.1 \\ft Study text\\ef* middle \\efe - \\ft Study end text\\efe* \\ex + \\xo 1.1 \\xt Gen 1.2\\ex* after',
        '',
      ].join('\n'),
    );
    expect(verses).toEqual(['Before middle after']);
  });

  it('reads milestones with attributes', async () => {
    const verses = await getVerseTexts(
      [
        '\\id MAT - Test',
        '\\c 1',
        '\\p',
        '\\v 1 \\ts-s |sid="t1"\\*First \\qt2-s |sid="q1" who="Jesus"\\*said\\qt2-e |eid="q1"\\* it.\\ts-e |eid="t1"\\*',
        '\\ts\\*',
        '\\v 2 Second.',
        '',
      ].join('\n'),
    );
    expect(verses).toEqual(['First said it.', 'Second.']);

    const tokens = await tokenize('\\p \\v 1 \\qt2-s |sid="q1" who="Jesus"\\*said\\qt2-e |eid="q1"\\* \\ts\\*');
    const start = tokens.find((t) => t.marker === 'qt2-s');
    expect(start?.type).toEqual(UsfmTokenType.Milestone);
    expect(start?.attributes?.map((a: UsfmAttribute) => [a.name, a.value])).toEqual([
      ['sid', 'q1'],
      ['who', 'Jesus'],
    ]);
    expect(tokens.find((t) => t.marker === 'qt2-e')?.type).toEqual(UsfmTokenType.MilestoneEnd);
    expect(tokens.find((t) => t.marker === 'ts')?.type).toEqual(UsfmTokenType.Milestone);
  });

  it('does not read a sidebar as verse text', async () => {
    const verses = await getVerseTexts(
      [
        '\\id MAT - Test',
        '\\c 1',
        '\\p',
        '\\v 1 Verse text.',
        '\\esb \\cat people\\cat*',
        '\\ms Sidebar heading',
        '\\p Sidebar text.',
        '\\esbe',
        '\\p',
        '\\v 2 More text.',
        '',
      ].join('\n'),
    );
    expect(verses).toEqual(['Verse text.', 'More text.']);
  });

  it('reads table cells 6 to 12 in text', async () => {
    const verses = await getVerseTexts(
      [
        '\\id MAT - Test',
        '\\c 1',
        '\\p',
        '\\v 1 Intro',
        '\\tr \\th6 a \\thr7 b \\thc8 c \\th12 d',
        '\\tr \\tc6 e \\tcr9 f \\tcc10 g \\tc11 h \\tcc12 i',
        '\\p',
        '\\v 2 Next',
        '',
      ].join('\n'),
    );
    expect(verses).toEqual(['Intro a b c d e f g h i', 'Next']);
    const tokens = await tokenize('\\tr \\th6 a \\tc12 b');
    expect(tokens.filter((t) => t.type === UsfmTokenType.Character).map((t) => t.marker)).toEqual(['th6', 'tc12']);
  });

  it('uses a project usfm.sty instead of the bundled sheet', async () => {
    const path = writeSheet(
      [
        '\\Marker p',
        '\\Name p - Paragraph',
        '\\StyleType Paragraph',
        '\\TextType VerseText',
        '\\TextProperties paragraph publishable vernacular',
        '',
        '\\Marker ef',
        '\\Endmarker ef*',
        '\\Name ef - project copy',
        '\\StyleType Character',
        '\\TextType VerseText',
        '\\TextProperties publishable vernacular',
        '',
      ].join('\n'),
      'usfm.sty',
    );

    const stylesheet = await createUsfmStylesheet(path);

    expect(stylesheet.getTag('ef').styleType).toEqual(UsfmStyleType.Character);
    expect(stylesheet.getTag('ef').textType).toEqual(UsfmTextType.VerseText);
    expect(stylesheet.getTag('esb').styleType).toEqual(UsfmStyleType.Unknown);
    expect(stylesheet.getTag('th6').styleType).toEqual(UsfmStyleType.Unknown);
  });

  it('lets custom.sty override the added entries', async () => {
    const path = writeSheet(
      [
        '\\Marker ef',
        '\\TextType VerseText',
        '',
        '\\Marker mi1 -',
        '',
        '\\Marker esb',
        '\\StyleType Character',
        '\\Endmarker esb*',
        '',
        '\\Marker zproject',
        '\\StyleType Paragraph',
        '\\TextType Other',
        '',
      ].join('\n'),
    );

    const stylesheet = await createUsfmStylesheet('usfm.sty', path);

    const ef = stylesheet.getTag('ef');
    expect(ef.textType).toEqual(UsfmTextType.VerseText);
    expect(ef.styleType).toEqual(UsfmStyleType.Note);
    expect(ef.endMarker).toEqual('ef*');
    expect(stylesheet.getTag('mi1').styleType).toEqual(UsfmStyleType.Unknown);
    expect(stylesheet.getTag('esb').styleType).toEqual(UsfmStyleType.Character);
    expect(stylesheet.getTag('mi2').styleType).toEqual(UsfmStyleType.Paragraph);
    expect(stylesheet.getTag('zproject').styleType).toEqual(UsfmStyleType.Paragraph);
  });

  it('reads margins and indents as fractions of an inch', async () => {
    const path = writeSheet(
      [
        '\\Marker zz',
        '\\StyleType Paragraph',
        '\\FirstLineIndent 0.125',
        '\\LeftMargin 0.5',
        '\\RightMargin .25',
        '',
      ].join('\n'),
    );
    const stylesheet = await createUsfmStylesheet('usfm.sty', path);

    const tag = stylesheet.getTag('zz');
    expect(tag.firstLineIndent).toBe(0.125);
    expect(tag.leftMargin).toBe(0.5);
    expect(tag.rightMargin).toBe(0.25);
  });

  it('reads the margins of the bundled usfm.sty', async () => {
    const stylesheet = await createUsfmStylesheet();

    const intro = stylesheet.getTag('ip');
    expect(intro.firstLineIndent).toBe(0.125);
    const indented = stylesheet.getTag('mi');
    expect(indented.leftMargin).toBe(0.25);
    expect(indented.rightMargin).toBe(0.25);
  });
});

describe('USFM translator section breaks', () => {
  const head = '\\id MAT\r\n\\c 1\r\n\\p\r\n\\v 1 First. ';

  it.each(SHEETS)('keeps them out of verse text and writes them back in %s', async (sheet) => {
    const tokenizer = new UsfmTokenizer(await createUsfmStylesheet(sheet));
    for (const [body, first, written] of [
      ['\\ts \\v 2 Second.', 'First.', '\\ts\\*\r\n\\v 2 Second.'],
      ['\\ts\\v 2 Second.', 'First.', '\\ts\\*\r\n\\v 2 Second.'],
      ['\\ts\r\n\\p\r\n\\v 2 Second.', 'First.', '\\ts\\*\r\n\\p\r\n\\v 2 Second.'],
      ['\\ts Third. \\v 2 Second.', 'First. Third.', '\\ts\\*Third.\r\n\\v 2 Second.'],
      ['\\ts\\* \\v 2 Second.', 'First.', '\\ts\\*\r\n\\v 2 Second.'],
      ['\\ts-s\\* \\v 2 Second.', 'First.', '\\ts-s\\*\r\n\\v 2 Second.'],
      ['\\ts-s |sid="x"\\* \\v 2 Second.', 'First.', '\\ts-s |x\\*\r\n\\v 2 Second.'],
    ]) {
      expect(await getVerseTexts(head + body, sheet), body).toEqual([first, 'Second.']);
      expect(tokenizer.detokenize(tokenizer.tokenize(head + body)), body).toEqual(head + written + '\r\n');
    }
  });

  it('reads a bare one at the end of the file', async () => {
    const usfm = '\\id MAT\r\n\\c 1\r\n\\p\r\n\\v 1 First.\r\n\\ts';
    const tokenizer = new UsfmTokenizer(await createUsfmStylesheet());

    expect(await getVerseTexts(usfm)).toEqual(['First.']);
    expect(tokenizer.tokenize(usfm).at(-1)?.type).toEqual(UsfmTokenType.Milestone);
    expect(tokenizer.detokenize(tokenizer.tokenize(usfm))).toEqual(
      '\\id MAT\r\n\\c 1\r\n\\p\r\n\\v 1 First. \\ts\\*\r\n',
    );
  });

  it.each([false, true])(
    'leaves an unclosed one with attributes as text (preserve whitespace: %s)',
    async (preserveWhitespace) => {
      const usfm = '\\id MAT\r\n\\c 1\r\n\\p\r\n\\v 1 First. \\ts |sid="x"\r\n\\v 2 Second.\r\n';
      const tokenizer = new UsfmTokenizer(await createUsfmStylesheet());

      const tokens = tokenizer.tokenize(usfm, preserveWhitespace);

      expect(tokens.filter((t) => t.type === UsfmTokenType.Milestone)).toEqual([]);
      expect(await getVerseTexts(usfm)).toEqual(['First. \\ts|sid="x"', 'Second.']);
      expect(tokenizer.detokenize(tokens, preserveWhitespace)).not.toContain('\\*');
    },
  );

  it('round-trips a bare one with preserved whitespace', async () => {
    const usfm = '\\id MAT\r\n\\c 1\r\n\\p\r\n\\v 1 First. \\ts\r\n\\v 2 Second.\r\n';
    const tokenizer = new UsfmTokenizer(await createUsfmStylesheet());

    expect(tokenizer.detokenize(tokenizer.tokenize(usfm, true), true)).toEqual(usfm.replace('\\ts', '\\ts\\*'));
  });

  it('leaves other unclosed milestones as text', async () => {
    expect(await getVerseTexts('\\id MAT\n\\c 1\n\\p\n\\v 1 First. \\qt-s who\n\\v 2 Second.')).toEqual([
      'First. \\qt-s who',
      'Second.',
    ]);
  });
});

describe('USFM unclosed and empty 3.1 markers', () => {
  it.each([
    ['\\ef + \\ft Note \\v 2 Second.', 'First.'],
    ['\\ef + \\ef* After. \\v 2 Second.', 'First. After.'],
  ])('keeps the next verse after %s', async (body, first) => {
    const usfm = '\\id MAT\r\n\\c 1\r\n\\p\r\n\\v 1 First. ' + body;
    const tokenizer = new UsfmTokenizer(await createUsfmStylesheet());

    expect(await getVerseTexts(usfm)).toEqual([first, 'Second.']);
    expect(tokenizer.detokenize(tokenizer.tokenize(usfm))).toContain('\\v 2 Second.');
  });

  it('runs an unclosed sidebar to the next chapter', async () => {
    const head = '\\id MAT\n\\c 1\n\\p\n\\v 1 First.\n\\esb\n\\p Side.\n';

    expect(await getVerseTexts(head + '\\v 2 Second.')).toEqual(['First.', '']);
    expect(await getVerseTexts(head + '\\c 2\n\\p\n\\v 1 Next.')).toEqual(['First.', 'Next.']);
  });
});

describe('USFM 3.1 stylesheet names', () => {
  it.each([
    ['usfm3_1.sty', 'usfm.sty'],
    ['usfm_sb3_1.sty', 'usfm_sb.sty'],
  ])('loads the bundled %s as %s', async (alias, bundled) => {
    const aliased = await createUsfmStylesheet(alias);
    const direct = await createUsfmStylesheet(bundled);

    expect(aliased.getTag('mi').styleType).toBe(direct.getTag('mi').styleType);
    expect(aliased.getTag('erq').styleType).toBe(direct.getTag('erq').styleType);
  });

  it('keeps erq only in the study Bible sheet', async () => {
    expect((await createUsfmStylesheet('usfm3_1.sty')).getTag('erq').styleType).toBe(UsfmStyleType.Unknown);
    expect((await createUsfmStylesheet('usfm_sb3_1.sty')).getTag('erq').styleType).not.toBe(UsfmStyleType.Unknown);
  });
});
