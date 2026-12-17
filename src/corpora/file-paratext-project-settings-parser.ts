import { readdir, readFile } from 'fs/promises';
import { join } from 'path';

import { ParatextProjectSettingsParserBase } from './paratext-project-settings-parser-base';
import { createUsfmStylesheet, UsfmStylesheet } from './usfm-stylesheet';

export class FileParatextProjectSettingsParser extends ParatextProjectSettingsParserBase {
  constructor(private readonly projectDir: string) {
    super();
  }

  protected async createStylesheet(fileName: string): Promise<UsfmStylesheet> {
    const stylesheetFileName = await this.getFileName(fileName);
    const customStylesheetFileName = await this.getFileName('custom.sty');
    return await createUsfmStylesheet(
      stylesheetFileName != null ? join(this.projectDir, stylesheetFileName) : fileName,
      customStylesheetFileName != null ? join(this.projectDir, customStylesheetFileName) : undefined,
    );
  }

  protected async exists(fileName: string): Promise<boolean> {
    return (await this.getFileName(fileName)) != null;
  }

  protected async find(extension: string): Promise<string | undefined> {
    return (await readdir(this.projectDir)).find((fileName) => fileName.endsWith(extension));
  }

  protected async open(fileName: string): Promise<Buffer> {
    return await readFile(join(this.projectDir, (await this.getFileName(fileName)) ?? fileName));
  }

  // File names match without regard to case, as in the C# and Python handlers.
  private async getFileName(caseInsensitiveFileName: string): Promise<string | undefined> {
    const wanted = caseInsensitiveFileName.toLowerCase();
    return (await readdir(this.projectDir)).find((fileName) => fileName.toLowerCase() === wanted);
  }
}
