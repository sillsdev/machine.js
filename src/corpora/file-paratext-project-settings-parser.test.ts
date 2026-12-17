import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { FileParatextProjectSettingsParser } from './file-paratext-project-settings-parser';

const SETTINGS = `<ScriptureText>
  <StyleSheet>usfm.sty</StyleSheet>
  <Versification>4</Versification>
  <LanguageIsoCode>en:::</LanguageIsoCode>
  <FullName>123</FullName>
  <Encoding>65001</Encoding>
  <Name>Abc</Name>
  <BiblicalTermsListSetting>Project:Abc:ProjectBiblicalTerms.xml</BiblicalTermsListSetting>
  <Naming PrePart="pre" PostPart="Abc.SFM" BookNameForm="MAT" />
</ScriptureText>`;

describe('FileParatextProjectSettingsParser', () => {
  let projectDir: string;

  beforeEach(() => {
    projectDir = mkdtempSync(join(tmpdir(), 'usfm-project-'));
  });

  afterEach(() => {
    rmSync(projectDir, { recursive: true, force: true });
  });

  it('reads the settings of a project folder', async () => {
    writeFileSync(join(projectDir, 'Settings.xml'), '\ufeff' + SETTINGS);

    const settings = await new FileParatextProjectSettingsParser(projectDir).parse();

    expect(settings.name).toEqual('Abc');
    expect(settings.fullName).toEqual('123');
    expect(settings.biblicalTermsListType).toEqual('Project');
    expect(settings.biblicalTermsProjectName).toEqual('Abc');
    expect(settings.biblicalTermsFileName).toEqual('ProjectBiblicalTerms.xml');
    expect(settings.languageCode).toEqual('en');
    expect(settings.fileNamePrefix).toEqual('pre');
    expect(settings.fileNameForm).toEqual('MAT');
    expect(settings.fileNameSuffix).toEqual('Abc.SFM');
    expect(settings.stylesheet.getTag('p')).toBeDefined();
  });

  it('rejects a terms list setting with fewer than three parts', async () => {
    writeFileSync(
      join(projectDir, 'Settings.xml'),
      '<ScriptureText><BiblicalTermsListSetting>Project:Abc</BiblicalTermsListSetting></ScriptureText>',
    );

    await expect(new FileParatextProjectSettingsParser(projectDir).parse()).rejects.toThrow(/BiblicalTermsListSetting/);
  });

  it('uses the default file naming and terms list when the settings have none', async () => {
    writeFileSync(join(projectDir, 'Settings.xml'), '<ScriptureText><Name>Abc</Name></ScriptureText>');

    const settings = await new FileParatextProjectSettingsParser(projectDir).parse();

    expect(settings.fileNamePrefix).toEqual('');
    expect(settings.fileNameForm).toEqual('41MAT');
    expect(settings.fileNameSuffix).toEqual('.SFM');
    expect(settings.biblicalTermsListType).toEqual('Major');
    expect(settings.biblicalTermsProjectName).toEqual('');
    expect(settings.biblicalTermsFileName).toEqual('BiblicalTerms.xml');
    expect(settings.languageCode).toBeUndefined();
  });
});
