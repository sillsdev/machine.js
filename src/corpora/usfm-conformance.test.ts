// Runs the official USFM test cases (https://github.com/usfm-bible/tcdocs, folder "tests") through the parser and
// compares each result with the committed baseline. Skipped unless USFM_TCDOCS_DIR names a local copy of tcdocs.
// The baseline belongs to tcdocs commit 48a991e (main, a 3.2 draft): git clone https://github.com/usfm-bible/tcdocs,
// git -C tcdocs checkout 48a991e, then set USFM_TCDOCS_DIR to the clone. Another commit may report differences.
// To update the baseline, run the test with the variable set, copy the lines it reports as "regression" or "changed"
// into baseline.tsv (with a one-line reason) and delete the lines it reports as "unexpected improvement".
import { XMLParser } from 'fast-xml-parser';
import { existsSync, readdirSync, readFileSync, statSync } from 'fs';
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
const ATTRIBUTES = /\|[^\\\n]*/g;
const LETTER = /\p{L}/gu;

interface Note {
  style: string | undefined;
  caller: string | undefined;
  category: string | undefined;
  text: string;
}

function normalize(text: string): string {
  return text.replace(WHITE_SPACE, '');
}

class Reduced {
  book: string | undefined;
  readonly sequence: string[] = [];
  readonly text = new Map<string, string>();
  readonly notes: Note[] = [];

  addText(chapter: string, verse: string, text: string): void {
    const key = `${chapter}|${verse}`;
    this.text.set(key, (this.text.get(key) ?? '') + normalize(text));
  }

  nonEmptyText(): [string, string][] {
    return [...this.text.entries()]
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

  addLetters(text: string): void {
    for (const letter of text.toLowerCase().match(LETTER) ?? []) {
      this.letters.set(letter, (this.letters.get(letter) ?? 0) + 1);
    }
  }

  override startBook(_state: UsfmParserState, _marker: string, code: string): void {
    this.result.book = code;
    this.addLetters(code);
  }

  override chapter(_state: UsfmParserState, number: string): void {
    this.chapterNumber = number;
    this.verseNumber = '0';
    this.result.sequence.push('c' + number);
  }

  override verse(_state: UsfmParserState, number: string): void {
    this.verseNumber = number;
    this.result.sequence.push('v' + number);
  }

  override startNote(_state: UsfmParserState, marker: string, caller: string, category: string | undefined): void {
    this.note = { style: marker, caller, category: category === '' ? undefined : category, text: '' };
    this.result.notes.push(this.note);
    if (caller) this.addLetters(caller);
  }

  override endNote(): void {
    this.note = undefined;
  }

  override text(_state: UsfmParserState, text: string): void {
    this.addLetters(text);
    if (this.note != null) this.note.text += normalize(text);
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
      }
      if (name === 'note') {
        reduced.notes.push({
          style: attributes.style,
          caller: attributes.caller,
          category: attributes.category,
          text: normalize(textOf(children)),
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
  if (expected.book !== actual.book) return 'differs: book code';
  if (!sameList(expected.sequence, actual.sequence)) return 'differs: chapter/verse sequence';
  const styleAndCaller = (notes: Note[]): string[] => notes.map((n) => `${n.style ?? ''}|${n.caller ?? ''}`);
  if (!sameList(styleAndCaller(expected.notes), styleAndCaller(actual.notes))) {
    return expected.notes.length !== actual.notes.length ||
      !sameList(
        expected.notes.map((n) => n.style),
        actual.notes.map((n) => n.style),
      )
      ? 'differs: note count/style/caller'
      : 'differs: note caller';
  }
  const category = (notes: Note[]): string[] => notes.map((n) => n.category ?? '');
  if (!sameList(category(expected.notes), category(actual.notes))) return 'differs: note category';
  const noteText = (notes: Note[]): string[] => notes.map((n) => n.text);
  if (!sameList(noteText(expected.notes), noteText(actual.notes))) return 'differs: note text';
  const flat = (r: Reduced): string[] => r.nonEmptyText().map(([key, value]) => `${key}=${value}`);
  if (!sameList(flat(expected), flat(actual))) return 'differs: verse text';
  return undefined;
}

function lostLetters(usfm: string, handler: RecordingHandler): boolean {
  const source = usfm.replace(MARKER, ' ').replace(ATTRIBUTES, ' ').toLowerCase();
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
  const shouldPass = match != null && match[1].trim() === 'pass';
  const usfm = readFileSync(usfmFile, 'utf8').replace(/^\ufeff/, '');
  const handler = new RecordingHandler();
  try {
    new UsfmParser(usfm, handler, stylesheet, undefined, false).processTokens();
  } catch {
    return 'throws';
  }
  if (!shouldPass) return lostLetters(usfm, handler) ? 'text lost' : undefined;
  const xmlFile = join(directory, 'origin.xml');
  if (!existsSync(xmlFile)) return undefined;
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

function readBaseline(): Map<string, string> {
  const baseline = new Map<string, string>();
  for (const line of readFileSync(BASELINE_PATH, 'utf8').split(/\r?\n/)) {
    if (line === '' || line.startsWith('#')) continue;
    const parts = line.split('\t');
    baseline.set(parts[0], parts[1]);
  }
  return baseline;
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

      const expected = readBaseline();
      const problems: string[] = [];
      for (const [id, result] of actual) {
        const known = expected.get(id);
        if (known == null) problems.push(`regression: ${id} now '${result}' (baseline: matches)`);
        else if (known !== result) problems.push(`changed: ${id} now '${result}' (baseline: '${known}')`);
      }
      for (const [id, known] of expected) {
        if (!actual.has(id)) problems.push(`unexpected improvement or missing case: ${id} (baseline: '${known}')`);
      }
      expect(problems.join('\n')).toBe('');
    }, 300_000);
  },
);
