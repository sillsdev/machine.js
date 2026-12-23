// Runs the official USFM test cases (https://github.com/usfm-bible/tcdocs, folder "tests") through the parser and
// compares each result with the committed baseline. Skipped unless USFM_TCDOCS_DIR names a local copy of tcdocs.
// The baseline belongs to tcdocs commit 48a991e (main, a 3.2 draft): git clone https://github.com/usfm-bible/tcdocs,
// git -C tcdocs checkout 48a991e, then set USFM_TCDOCS_DIR to the clone. Another commit may report differences.
// To update the baseline, run the test with the variable set. Copy each tab-separated line it prints under "regression"
// or "changed" into baseline.tsv (replacing the case's old line), write the reason in place of TODO, and delete the
// lines of the cases it reports as "unexpected improvement".
import { XMLParser } from 'fast-xml-parser';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, relative, sep } from 'path';
import { describe, expect, it } from 'vitest';

import { TEST_DATA_PATH } from './test-helpers';
import { UsfmParser } from './usfm-parser';
import { UsfmParserHandlerBase } from './usfm-parser-handler-base';
import { UsfmParserState } from './usfm-parser-state';
import { createUsfmStylesheet, UsfmStylesheet } from './usfm-stylesheet';

const TCDOCS_DIR = process.env.USFM_TCDOCS_DIR;
const BASELINE_PATH = join(TEST_DATA_PATH, 'usfm-conformance', 'baseline.tsv');

const WHITE_SPACE = /[\s\u00a0\u200b-\u200f\u2028\u2029\ufeff]+/g;
const MARKER = /\\\+?[A-Za-z0-9-]+\*?/g;
const ATTRIBUTES = /\|[^\\]*/g;
const LETTER = /\p{L}/gu;
// USX elements that start a word, as the parser's start events for them do. A verse starts one too, which matters when a
// source repeats a verse number and the two texts are joined.
const BLOCK_ELEMENTS = new Set(['para', 'row', 'cell']);

interface Note {
  style: string | undefined;
  caller: string | undefined;
  category: string | undefined;
  text: string;
}

function normalize(text: string): string {
  return text.replace(WHITE_SPACE, ' ').trim();
}

class Reduced {
  book: string | undefined;
  readonly sequence: string[] = [];
  readonly text = new Map<string, string>();
  readonly notes: Note[] = [];

  addText(chapter: string, verse: string, text: string): void {
    const key = `${chapter}|${verse}`;
    this.text.set(key, (this.text.get(key) ?? '') + text);
  }

  nonEmptyText(): [string, string][] {
    return [...this.text.entries()]
      .map(([key, value]): [string, string] => [key, normalize(value)])
      .filter(([, value]) => value !== '')
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  }
}

class RecordingHandler extends UsfmParserHandlerBase {
  readonly result = new Reduced();
  readonly letters = new Map<string, number>();
  private chapterNumber = '0';
  private verseNumber = '0';
  private note: Note | undefined;

  addLetters(...values: (string | undefined)[]): void {
    for (const value of values) {
      if (!value) continue;
      for (const letter of value.toLowerCase().match(LETTER) ?? []) {
        this.letters.set(letter, (this.letters.get(letter) ?? 0) + 1);
      }
    }
  }

  override startBook(_state: UsfmParserState, _marker: string, code: string): void {
    this.result.book = code;
    this.addLetters(code);
  }

  override chapter(
    _state: UsfmParserState,
    number: string,
    _marker: string,
    altNumber: string | undefined,
    pubNumber: string | undefined,
  ): void {
    this.chapterNumber = number;
    this.verseNumber = '0';
    this.result.sequence.push('c' + number);
    this.addLetters(number, altNumber, pubNumber);
  }

  override verse(
    _state: UsfmParserState,
    number: string,
    _marker: string,
    altNumber: string | undefined,
    pubNumber: string | undefined,
  ): void {
    this.verseNumber = number;
    this.result.sequence.push('v' + number);
    this.addLetters(number, altNumber, pubNumber);
    this.breakWord();
  }

  override startPara(): void {
    this.breakWord();
  }

  override startRow(): void {
    this.breakWord();
  }

  override startCell(): void {
    this.breakWord();
  }

  private breakWord(): void {
    if (this.note == null) this.result.addText(this.chapterNumber, this.verseNumber, ' ');
  }

  override startNote(_state: UsfmParserState, marker: string, caller: string, category: string | undefined): void {
    this.note = { style: marker, caller, category: category === '' ? undefined : category, text: '' };
    this.result.notes.push(this.note);
    this.addLetters(caller, category);
  }

  override endNote(): void {
    this.note = undefined;
  }

  override startSidebar(_state: UsfmParserState, _marker: string, category: string | undefined): void {
    this.addLetters(category);
  }

  override ref(_state: UsfmParserState, _marker: string, display: string, _target: string): void {
    if (display !== '') this.recordText(display);
  }

  override text(_state: UsfmParserState, text: string): void {
    this.recordText(text);
  }

  private recordText(text: string): void {
    this.addLetters(text);
    if (this.note != null) this.note.text += text;
    else this.result.addText(this.chapterNumber, this.verseNumber, text);
  }
}

type XmlNode = Record<string, unknown>;

function readExpected(xmlFile: string): Reduced {
  const parser = new XMLParser({
    preserveOrder: true,
    ignoreAttributes: false,
    attributeNamePrefix: '',
    parseAttributeValue: false,
    parseTagValue: false,
    trimValues: false,
  });
  const reduced = new Reduced();
  let chapter = '0';
  let verse = '0';

  const textOf = (nodes: XmlNode[]): string =>
    nodes
      .map((node) => {
        if ('#text' in node) return String(node['#text']);
        const name = Object.keys(node).find((k) => k !== ':@')!;
        return textOf(node[name] as XmlNode[]);
      })
      .join('');

  const walk = (nodes: XmlNode[]): void => {
    for (const node of nodes) {
      if ('#text' in node) {
        reduced.addText(chapter, verse, String(node['#text']));
        continue;
      }
      const name = Object.keys(node).find((k) => k !== ':@')!;
      const attributes = (node[':@'] ?? {}) as Record<string, string>;
      const children = node[name] as XmlNode[];
      if (name === 'book') reduced.book = attributes.code;
      if (name === 'chapter' && attributes.number) {
        chapter = attributes.number;
        verse = '0';
        reduced.sequence.push('c' + attributes.number);
      }
      if (name === 'verse' && attributes.number) {
        verse = attributes.number;
        reduced.sequence.push('v' + attributes.number);
        reduced.addText(chapter, verse, ' ');
      }
      if (BLOCK_ELEMENTS.has(name)) reduced.addText(chapter, verse, ' ');
      if (name === 'note') {
        reduced.notes.push({
          style: attributes.style,
          caller: attributes.caller,
          category: attributes.category,
          text: textOf(children),
        });
        continue;
      }
      walk(children);
    }
  };
  walk(parser.parse(readFileSync(xmlFile, 'utf8')) as XmlNode[]);
  return reduced;
}

function sameList<T>(a: T[], b: T[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

function compare(expected: Reduced, actual: Reduced): string | undefined {
  const diffs: string[] = [];
  if (expected.book !== actual.book) diffs.push('book code');
  if (!sameList(expected.sequence, actual.sequence)) diffs.push('chapter/verse sequence');
  const styleAndCaller = (notes: Note[]): string[] => notes.map((n) => `${n.style ?? ''}|${n.caller ?? ''}`);
  if (!sameList(styleAndCaller(expected.notes), styleAndCaller(actual.notes))) {
    diffs.push(
      expected.notes.length !== actual.notes.length ||
        !sameList(
          expected.notes.map((n) => n.style),
          actual.notes.map((n) => n.style),
        )
        ? 'note count/style/caller'
        : 'note caller',
    );
  }
  if (expected.notes.length === actual.notes.length) {
    const category = (notes: Note[]): string[] => notes.map((n) => n.category ?? '');
    if (!sameList(category(expected.notes), category(actual.notes))) diffs.push('note category');
    const noteText = (notes: Note[]): string[] => notes.map((n) => normalize(n.text));
    if (!sameList(noteText(expected.notes), noteText(actual.notes))) diffs.push('note text');
  }
  const flat = (r: Reduced): string[] => r.nonEmptyText().map(([key, value]) => `${key}=${value}`);
  if (!sameList(flat(expected), flat(actual))) diffs.push('verse text');
  return diffs.length === 0 ? undefined : `differs: ${diffs.join('; ')}`;
}

function lostLetters(usfm: string, handler: RecordingHandler): boolean {
  // Strip attribute spans before markers so multiline attributes end at the closing backslash.
  const source = usfm.replace(ATTRIBUTES, ' ').replace(MARKER, ' ').toLowerCase();
  const counts = new Map<string, number>();
  for (const letter of source.match(LETTER) ?? []) counts.set(letter, (counts.get(letter) ?? 0) + 1);
  return [...counts].some(([letter, count]) => count > (handler.letters.get(letter) ?? 0));
}

function evaluate(
  stylesheet: UsfmStylesheet,
  directory: string,
  usfmFile: string,
  metadata: string,
): string | undefined {
  const match = /<validated>([\s\S]*?)<\/validated>/.exec(metadata);
  if (match == null) return 'invalid metadata: missing <validated>';
  const status = match[1].trim();
  if (status !== 'pass' && status !== 'fail') return `invalid metadata: unexpected <validated> '${status}'`;
  const shouldPass = status === 'pass';
  const usfm = readFileSync(usfmFile, 'utf8').replace(/^\ufeff/, '');
  const handler = new RecordingHandler();
  try {
    new UsfmParser(usfm, handler, stylesheet, undefined, false).processTokens();
  } catch {
    return 'throws';
  }
  if (!shouldPass) return lostLetters(usfm, handler) ? 'text lost' : undefined;
  const xmlFile = join(directory, 'origin.xml');
  if (!existsSync(xmlFile)) return 'missing origin.xml';
  return compare(readExpected(xmlFile), handler.result);
}

function findCases(directory: string, found: string[] = []): string[] {
  for (const entry of readdirSync(directory)) {
    const path = join(directory, entry);
    if (statSync(path).isDirectory()) findCases(path, found);
    else if (entry === 'metadata.xml') found.push(directory);
  }
  return found;
}

function readBaseline(path: string = BASELINE_PATH): Map<string, string> {
  const baseline = new Map<string, string>();
  const lines = readFileSync(path, 'utf8').split(/\r?\n/);
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (line === '' || line.startsWith('#')) continue;
    const parts = line.split('\t');
    if (parts.length !== 3 || parts[0].trim() === '' || parts[1].trim() === '') {
      throw new Error(`${path}:${String(index + 1)}: expected 'case<TAB>result<TAB>reason'`);
    }
    const [caseId, result] = parts;
    if (baseline.has(caseId)) {
      throw new Error(`${path}:${String(index + 1)}: duplicate case id '${caseId}'`);
    }
    baseline.set(caseId, result);
  }
  return baseline;
}

function reportProblems(actual: Map<string, string>, expected: Map<string, string>): string[] {
  const problems: string[] = [];
  for (const [id, result] of actual) {
    const known = expected.get(id);
    if (known == null) problems.push(`# regression (baseline: matches)\n${id}\t${result}\tTODO`);
    else if (known !== result) problems.push(`# changed (baseline: '${known}')\n${id}\t${result}\tTODO`);
  }
  for (const [id, known] of expected) {
    if (!actual.has(id)) problems.push(`# unexpected improvement or missing case: ${id} (baseline: '${known}')`);
  }
  return problems;
}

describe.skipIf(!TCDOCS_DIR)(
  'official USFM test cases (set USFM_TCDOCS_DIR to a local copy of usfm-bible/tcdocs)',
  () => {
    it('match the baseline', async () => {
      const testsDir = join(TCDOCS_DIR!, 'tests');
      expect(existsSync(testsDir), `${testsDir} does not exist`).toBe(true);

      const stylesheet = await createUsfmStylesheet('usfm.sty');
      const actual = new Map<string, string>();
      let cases = 0;
      for (const directory of findCases(testsDir).sort()) {
        const usfmFile = ['origin.usfm', 'origin.sfm'].map((n) => join(directory, n)).find((p) => existsSync(p));
        if (usfmFile == null) continue;
        cases++;
        const id = relative(testsDir, directory).split(sep).join('/');
        const result = evaluate(stylesheet, directory, usfmFile, readFileSync(join(directory, 'metadata.xml'), 'utf8'));
        if (result != null) actual.set(id, result);
      }
      expect(cases).toBeGreaterThan(0);

      const problems = reportProblems(actual, readBaseline());
      // expect.fail prints the lines as they are; a failed toBe would print them as a diff.
      if (problems.length > 0) expect.fail(problems.join('\n'));
    }, 300_000);
  },
);

describe('USFM conformance harness', () => {
  it('records ref display text and callback-only arguments', async () => {
    const stylesheet = await createUsfmStylesheet('usfm.sty');
    const usfm = [
      '\\id GEN',
      '\\c 1a \\ca 2a\\ca* \\cp First',
      '\\p',
      '\\v 3b \\va 4b\\va*\\vp Three\\vp* Hello\\f + \\cat People\\cat* \\ft See \\ref Micah 5:2|MIC 5:2\\ref*\\f*',
      '\\esb \\esbc Background\\esbc*',
      '\\p Sidebar',
      '\\esbe',
      '',
    ].join('\n');
    const handler = new RecordingHandler();
    new UsfmParser(usfm, handler, stylesheet, undefined, false).processTokens();

    expect(lostLetters(usfm, handler)).toBe(false);
    expect(lostLetters(usfm + 'Z', handler)).toBe(true);
    expect(new Map(handler.result.nonEmptyText()).get('1a|3b')).toBe('Hello Sidebar');
    expect(handler.result.notes.map((n) => ({ ...n, text: normalize(n.text) }))).toEqual([
      { style: 'f', caller: '+', category: 'People', text: 'See Micah 5:2' },
    ]);

    handler.ref(null as unknown as UsfmParserState, 'ref', ' Also John', 'JHN 1:1');
    expect(new Map(handler.result.nonEmptyText()).get('1a|3b')).toBe('Hello Sidebar Also John');
    expect(lostLetters(usfm + ' Also John', handler)).toBe(false);
  });

  it('compares and reports all differences', () => {
    const expected = new Reduced();
    expected.book = 'GEN';
    expected.sequence.push('c1');
    expected.notes.push({ style: 'f', caller: '+', category: 'People', text: 'Alpha' });
    expected.addText('1', '1', 'One');

    const matching = new Reduced();
    matching.book = 'GEN';
    matching.sequence.push('c1');
    matching.notes.push({ style: 'f', caller: '+', category: 'People', text: 'Alpha' });
    matching.addText('1', '1', 'One');
    expect(compare(expected, matching)).toBeUndefined();

    const actual = new Reduced();
    actual.book = 'EXO';
    actual.sequence.push('c2');
    actual.notes.push({ style: 'f', caller: '-', category: 'Places', text: 'Beta' });
    actual.addText('1', '1', 'Two');
    expect(compare(expected, actual)).toBe(
      'differs: book code; chapter/verse sequence; note caller; note category; note text; verse text',
    );

    const fewerNotes = new Reduced();
    fewerNotes.book = 'GEN';
    fewerNotes.sequence.push('c1');
    fewerNotes.addText('1', '1', 'Two');
    expect(compare(expected, fewerNotes)).toBe('differs: note count/style/caller; verse text');
  });

  it('reports a lost word break', () => {
    const reduced = (verseText: string, noteText: string): Reduced => {
      const result = new Reduced();
      result.addText('1', '1', verseText);
      result.notes.push({ style: 'f', caller: '+', category: undefined, text: noteText });
      return result;
    };
    const expected = reduced(' one\n  two ', 'three four');

    expect(compare(expected, reduced('one two', 'three  four'))).toBeUndefined();
    expect(compare(expected, reduced('onetwo', 'threefour'))).toBe('differs: note text; verse text');
  });

  it('breaks words at blocks in parser and USX text', async () => {
    const stylesheet = await createUsfmStylesheet('usfm.sty');
    const usfm = '\\id GEN\n\\c 1\n\\p\n\\v 1 one\n\\p two\n\\tr \\tc1 three\\tc2 four\n';
    const handler = new RecordingHandler();
    new UsfmParser(usfm, handler, stylesheet, undefined, false).processTokens();

    const dir = mkdtempSync(join(tmpdir(), 'usfm-conformance-'));
    try {
      const xmlFile = join(dir, 'origin.xml');
      const xml =
        '<usx><book code="GEN"/><chapter number="1"/><para><verse number="1"/>one</para><para>two</para>' +
        '<table><row><cell>three</cell><cell>four</cell></row></table></usx>';
      writeFileSync(xmlFile, xml, 'utf8');
      const expected = readExpected(xmlFile).nonEmptyText();

      expect(expected).toEqual([['1|1', 'one two three four']]);
      expect(handler.result.nonEmptyText()).toEqual(expected);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('prints problem lines that load as a baseline', () => {
    const actual = new Map([
      ['case/a', 'throws'],
      ['case/b', 'text lost'],
    ]);
    const known = new Map([
      ['case/b', 'throws'],
      ['case/c', 'throws'],
    ]);

    const dir = mkdtempSync(join(tmpdir(), 'usfm-conformance-'));
    try {
      const baselineFile = join(dir, 'baseline.tsv');
      writeFileSync(baselineFile, reportProblems(actual, known).join('\n') + '\n', 'utf8');
      expect(readBaseline(baselineFile)).toEqual(actual);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('does not count multiline milestone attributes as lost text', async () => {
    const stylesheet = await createUsfmStylesheet('usfm.sty');
    const usfm = '\\id GEN\n\\c 1\n\\p\n\\v 22 Before \\qt1-s |sid="qt1_ACT_17:22"\nwho="Paul"\\*After\n';
    const handler = new RecordingHandler();
    new UsfmParser(usfm, handler, stylesheet, undefined, false).processTokens();

    expect(new Map(handler.result.nonEmptyText()).get('1|22')).toBe('Before After');
    expect(lostLetters(usfm, handler)).toBe(false);
  });

  it('reports invalid metadata and missing origin.xml', async () => {
    const stylesheet = await createUsfmStylesheet('usfm.sty');
    const dir = mkdtempSync(join(tmpdir(), 'usfm-conformance-'));
    try {
      const usfmFile = join(dir, 'origin.usfm');
      writeFileSync(usfmFile, '\\id GEN\n\\c 1\n\\p\n\\v 1 Text\n', 'utf8');

      expect(evaluate(stylesheet, dir, usfmFile, '<test-metadata></test-metadata>')).toBe(
        'invalid metadata: missing <validated>',
      );
      expect(evaluate(stylesheet, dir, usfmFile, '<test-metadata><validated>maybe</validated></test-metadata>')).toBe(
        "invalid metadata: unexpected <validated> 'maybe'",
      );
      expect(evaluate(stylesheet, dir, usfmFile, '<test-metadata><validated>pass</validated></test-metadata>')).toBe(
        'missing origin.xml',
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('validates baseline.tsv and rejects malformed or duplicate rows', () => {
    expect(readBaseline().size).toBeGreaterThan(0);

    const dir = mkdtempSync(join(tmpdir(), 'usfm-conformance-'));
    try {
      const invalidContents = [
        'missing-tab\n',
        'case/a\tonly-two-columns\n',
        '\tdiffers: verse text\treason\n',
        '   \tdiffers: verse text\treason\n',
        'case/a\t\treason\n',
        'case/a\t   \treason\n',
        'case/a\tdiffers: verse text\treason\textra\n',
        'case/a\tdiffers: verse text\treason\ncase/a\tthrows\tduplicate\n',
      ];
      const baselineFile = join(dir, 'baseline.tsv');
      for (const content of invalidContents) {
        writeFileSync(baselineFile, content, 'utf8');
        expect(() => readBaseline(baselineFile)).toThrow();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
