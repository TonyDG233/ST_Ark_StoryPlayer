export interface ExtractedChangelogSection {
  readonly entries: string[];
  readonly body: string;
}

export function bumpSemver(current: string, spec: string): string;

export function extractChangelogSection(
  markdown: string,
  version: string,
): ExtractedChangelogSection;
