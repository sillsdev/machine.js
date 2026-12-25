import { describe, expect, it } from 'vitest';

import { parseUsfm, UsfmParser } from './usfm-parser';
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

// What the parser state says where the handler is called. The tests in this file port the parser parts of sillsdev/machine
// tests (UsfmMemoryTextTests); the C# text classes have no counterpart here, so they check the parser state directly.
interface Seen {
  kind: string;
  data?: string;
  book: string;
  chapter: number;
  verseNum: number;
  verse: string;
  isVerseText: boolean;
}

class StateRecorder extends UsfmParserHandlerBase {
  readonly seen: Seen[] = [];

  override startBook(state: UsfmParserState, _marker: string, code: string): void {
    this.record(state, 'book', code);
  }

  override chapter(state: UsfmParserState, number: string): void {
    this.record(state, 'chapter', number);
  }

  override verse(state: UsfmParserState, number: string): void {
    this.record(state, 'verse', number);
  }

  override text(state: UsfmParserState, text: string): void {
    this.record(state, 'text', text);
  }

  private record(state: UsfmParserState, kind: string, data: string): void {
    const verseRef = state.verseRef;
    this.seen.push({
      kind,
      data,
      book: verseRef.book,
      chapter: verseRef.chapterNum,
      verseNum: verseRef.verseNum,
      verse: verseRef.verse,
      isVerseText: state.isVerseText,
    });
  }
}

function parse(usfm: string): Seen[] {
  const handler = new StateRecorder();
  new UsfmParser(usfm, handler).processTokens();
  return handler.seen;
}

function verses(usfm: string): [string, number, string][] {
  return parse(usfm)
    .filter((s) => s.kind === 'verse')
    .map((s) => [s.data ?? '', s.verseNum, s.verse]);
}

// sillsdev/machine #375: missing or invalid verse numbers
describe('UsfmParser verse numbers (machine #375)', () => {
  it('reads non-Latin digits as the verse number', () => {
    expect(verses('\\id MAT - Test\n\\c 1\n\\p\n\\v १ Verse 1\n\\v 3,৪ Verses 3 and 4\n\\p\n')).toEqual([
      ['१', 1, '१'],
      ['3,৪', 3, '3,৪'],
    ]);
  });

  it('keeps the verse number at 0 for a verse marker without a number', () => {
    const seen = parse('\\id MAT - Test\n\\c 1\n\\p\n\\v\n\\b\n');
    expect(seen.filter((s) => s.kind === 'verse').map((s) => [s.verseNum, s.verse])).toEqual([[0, '0']]);
  });

  it('keeps the verse number at 0 for repeated verse markers without a number', () => {
    expect(verses('\\id MAT - Test\n\\c 1\n\\p\n\\v\n\\p\n\\v\n\\p\n\\v\n\\p\n').map((v) => [v[1], v[2]])).toEqual([
      [0, '0'],
      [0, '0'],
      [0, '0'],
    ]);
  });

  it('keeps the verse number at 0 for a verse marker followed by a marker', () => {
    expect(verses('\\id MAT - Test\n\\c 1\n\\s heading text\n\\v  \\vn 1 verse text\n').map((v) => v[1])).toEqual([0]);
  });

  it('keeps the previous verse for a verse marker without a number in the middle of a verse', () => {
    expect(
      verses('\\id MAT - Test\n\\c 1\n\\p\n\\v 1 verse 1 text\n\\v\n\\v 2 verse 2 text\n').map((v) => [v[1], v[2]]),
    ).toEqual([
      [1, '1'],
      [1, '1'],
      [2, '2'],
    ]);
  });

  it('ignores verse numbers that are not numbers', () => {
    const seen = parse(
      '\\id MAT - Test\n\\c 1\n\\p\n\\v BK1 text goes here\n\\v BK 2 text goes here\n\\v BK 3 text goes here\n',
    );
    expect(seen.filter((s) => s.kind === 'verse').map((s) => [s.data, s.verseNum, s.verse])).toEqual([
      ['BK1', 0, '0'],
      ['BK', 0, '0'],
      ['BK', 0, '0'],
    ]);
    expect(
      seen
        .filter((s) => s.kind === 'text')
        .slice(1)
        .map((s) => s.data?.trim()),
    ).toEqual(['text goes here', '2 text goes here', '3 text goes here']);
  });

  it('keeps the number of a verse range that is not finished', () => {
    expect(verses('\\id MAT - Test\n\\c 1\n\\s heading text\n\\p\n\\q1\n\\v 1,\n\\q1 verse 1 text\n')).toEqual([
      ['1,', 1, '1,'],
    ]);
  });

  it('does not throw for a verse marker without a number before any verse', () => {
    expect(() => parse('\\id GEN\\c 1\\p\\v x b')).not.toThrow();
    expect(() => parse('\\v')).not.toThrow();
    expect(() => parse('\\p\\v 1-1 x')).not.toThrow();
  });

  it('keeps verse 1 when a later verse marker has an invalid number', () => {
    const seen = parse('\\id GEN\\c 1\\p\\v 1 a\\v x b');
    const last = seen.filter((s) => s.kind === 'text').pop()!;
    expect([last.data, last.verseNum, last.verse]).toEqual(['b', 1, '1']);
  });
});

// sillsdev/machine #344 and the isVerseText check from ca8f5854: text before verse 1 is not verse text, unless the
// chapter has a verse 0
describe('UsfmParser verse 0 (machine #344)', () => {
  function verseText(usfm: string): [string, boolean][] {
    return parse(usfm)
      .filter((s) => s.kind === 'text')
      .map((s) => [s.data?.trim() ?? '', s.isVerseText]);
  }

  it('does not treat text before verse 1 as verse text', () => {
    expect(verseText('\\id MAT - Test\n\\c 1\n\\p x\n\\v 1 Verse one.\n')).toEqual([
      ['- Test', false],
      ['x', false],
      ['Verse one.', true],
    ]);
  });

  it('treats text before any chapter as verse text, as the C# reader does', () => {
    expect(verseText('\\p x')).toEqual([['x', true]]);
    expect(verseText('\\id GEN\\p x')).toEqual([['x', false]]);
  });

  it('does not treat text after an invalid or non-positive chapter as verse text', () => {
    expect(verseText('\\c abc\\p x')).toEqual([['x', false]]);
    expect(verseText('\\c 0\\p x')).toEqual([['x', false]]);
    expect(verseText('\\c\\p x')).toEqual([['x', false]]);
    expect(verseText('\\c \\p x')).toEqual([['x', false]]);
  });

  it('treats a leading invalid verse as verse 0 and not verse text', () => {
    const seen = parse('\\v x a\\v 1 b');
    expect(seen.filter((s) => s.kind === 'verse').map((s) => s.verseNum)).toEqual([0, 1]);
    expect(seen.filter((s) => s.kind === 'text').map((s) => [s.data, s.isVerseText])).toEqual([
      ['a ', false],
      ['b', true],
    ]);
  });

  it('treats verse 0 after a chapter marker as verse text', () => {
    expect(verseText('\\c 1\\p\\v 0 a')).toEqual([['a', true]]);
  });

  it('treats the text of an explicit verse 0 as verse text', () => {
    expect(verseText('\\id MAT - Test\n\\h\n\\mt\n\\c 1\n\\p \\v 0 Verse zero.\n\\s\n\\p \\v 1 Verse one.\n')).toEqual([
      ['- Test', false],
      ['Verse zero.', true],
      ['Verse one.', true],
    ]);
  });

  it('says whether the chapter has a verse 0', () => {
    const usfm = '\\id MAT\n\\c 1\n\\p \\v 0 a\n\\c 2\n\\p b\n\\v 1 c\n';
    const parser = new UsfmParser(usfm);
    const seen: [string, boolean][] = [];
    while (parser.processToken()) {
      if (parser.state.token?.text != null) {
        seen.push([parser.state.token.text.trim(), parser.state.chapterHasVerseZero]);
      }
    }
    expect(seen).toEqual([
      ['a', true],
      ['b', false],
      ['c', false],
    ]);
  });

  it('does not count a verse that is not a number as verse 0', () => {
    expect(verseText('\\id MAT\n\\c 1\n\\p \\v x a\n')).toEqual([['a', false]]);
  });
});

// sillsdev/machine #407: an invalid book id. The parser keeps three characters of the id.
describe('UsfmParser book id (machine #407)', () => {
  function startBook(usfm: string): { code: string; book: string }[] {
    const books: { code: string; book: string }[] = [];
    const handler = new (class extends UsfmParserHandlerBase {
      override startBook(state: UsfmParserState, _marker: string, code: string): void {
        books.push({ code, book: state.verseRef.book });
      }
    })();
    new UsfmParser(usfm, handler).processTokens();
    return books;
  }

  it('keeps three characters of a book id that is too long', () => {
    expect(startBook('\\id MATTHEW\n\\c 1\n')).toEqual([{ code: 'MAT', book: 'MAT' }]);
    expect(startBook('\\id TOOLONG\n')).toEqual([{ code: 'TOO', book: '' }]);
  });

  it('upper cases the book id', () => {
    expect(startBook('\\id Matt - Test\n')).toEqual([{ code: 'MAT', book: 'MAT' }]);
  });

  it('leaves a book id of three characters or fewer alone', () => {
    expect(startBook('\\id GEN\n')).toEqual([{ code: 'GEN', book: 'GEN' }]);
    expect(startBook('\\id X\n')).toEqual([{ code: 'X', book: '' }]);
  });
});

// Not a port: VerseRef.verseNum of @sillsdev/scripture leaves the verse string as it was, while C# and Python clear it
describe('UsfmParser verse reset', () => {
  it('drops an earlier verse range when a chapter starts', () => {
    const seen = parse('\\id DAN\\c 3\\p\\v 1-33 a\\c 4\\p b');
    const chapter = seen.find((s) => s.kind === 'chapter' && s.data === '4')!;
    expect([chapter.book, chapter.chapter, chapter.verseNum, chapter.verse]).toEqual(['DAN', 4, 0, '0']);
    expect(seen[seen.length - 1].verse).toEqual('0');
  });

  it('drops an earlier verse range when a book starts', () => {
    const seen = parse('\\id DAN\\c 3\\p\\v 1-33 a\\id MAT\\p b');
    expect(seen[seen.length - 1].verse).toEqual('0');
  });
});

// sillsdev/machine #666: the Paratext setting AllowInvisibleChars keeps ~ as it is
describe('UsfmParser allowInvisibleChars (machine #666)', () => {
  function texts(usfm: string, allowInvisibleChars?: boolean): string[] {
    const found: string[] = [];
    const handler = new (class extends UsfmParserHandlerBase {
      override text(_state: UsfmParserState, text: string): void {
        found.push(text);
      }
    })();
    new UsfmParser(usfm, handler, 'usfm.sty', undefined, false, allowInvisibleChars).processTokens();
    return found;
  }

  it('replaces ~ with a no-break space by default', () => {
    expect(texts('\\id MAT\n\\c 1\n\\p\n\\v 1 a~b\n')).toEqual(['a\u00A0b']);
    expect(texts('\\id MAT\n\\c 1\n\\p\n\\v 1 a~b\n', false)).toEqual(['a\u00A0b']);
  });

  it('keeps ~ when invisible characters are allowed', () => {
    expect(texts('\\id MAT\n\\c 1\n\\p\n\\v 1 a~b\n', true)).toEqual(['a~b']);
  });

  it('is passed on by parseUsfm', async () => {
    const found: string[] = [];
    const handler = new (class extends UsfmParserHandlerBase {
      override text(_state: UsfmParserState, text: string): void {
        found.push(text);
      }
    })();
    await parseUsfm('\\p a~b', handler, 'usfm.sty', undefined, false, true);
    await parseUsfm('\\p a~b', handler);
    expect(found).toEqual(['a~b', 'a\u00A0b']);
  });
});
