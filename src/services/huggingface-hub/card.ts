/**
 * @fileoverview Splits a repository's README into its metadata block and one section per heading. Joining every section's text in order gives back the README.
 * @module services/huggingface-hub/card
 */

/** One section of a README. */
export interface CardSection {
  /** Length of `text` in UTF-16 code units. */
  chars: number;
  /** Heading text as written, on a section that starts with one. */
  heading?: string;
  /** 0 is always the metadata block; text sections count from 1, with or without one. */
  index: number;
  kind: 'metadata' | 'text';
  /** Heading level, 1 to 6. */
  level?: number;
  /** Where `text` starts in the README, in UTF-16 code units. */
  offset: number;
  text: string;
}

const ATX_OPENING = /^ {0,3}(#{1,6})(?=[ \t]|$)/;
/**
 * What opens or closes a fence, without the info string after it. At any indentation: in a list item a fence is indented with the item, and its two ends often differ. The info string stays out because `.` stops at U+2028, which does not end a line here, and a pattern that then fails backtracks polynomially.
 */
const FENCE = /^[ \t]*(`{3,}|~{3,})/;

/**
 * Reads an ATX heading. The title is cut in steps because one pattern for the whole line backtracks polynomially on a long run of spaces, and authors control this text.
 */
function parseHeading(line: string): { level: number; title: string } | undefined {
  const [opening, hashes] = ATX_OPENING.exec(line) ?? [];
  if (opening === undefined || !hashes) return;
  const title = line
    .slice(opening.length)
    .trim()
    .replace(/(?:^|[ \t])#+$/, '')
    .trimEnd();
  return { level: hashes.length, title };
}

/** Splits text into lines that keep their line breaks. */
const toLines = (text: string): string[] => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];

/** Number of lines the YAML block takes at the top of a README, both `---` lines included; 0 without one. */
function countMetadataLines(lines: readonly string[]): number {
  const opening = lines.findIndex((line) => line.trim() !== '');
  if (lines[opening]?.trim() !== '---') return 0;
  const closing = lines.findIndex((line, i) => i > opening && line.trimEnd() === '---');
  return closing === -1 ? 0 : closing + 1;
}

/**
 * Splits a README at its ATX headings, ignoring `#` lines inside fenced code. Text before the first heading is its own section unless it is blank, in which case it opens the section that follows. The text must already use LF line endings.
 */
export function splitCard(card: string): CardSection[] {
  const lines = toLines(card);
  const metadataLines = countMetadataLines(lines);
  let metadata = lines.slice(0, metadataLines).join('');

  const sections: Omit<CardSection, 'chars' | 'index' | 'offset'>[] = [];
  let fence: string | undefined;
  /** Blank lines that no section has taken yet. */
  let leading = '';
  for (const line of lines.slice(metadataLines)) {
    const content = line.replace(/\n$/, '');
    const [opening = '', marker] = FENCE.exec(content) ?? [];
    const info = content.slice(opening.length);
    if (fence !== undefined) {
      const closes = marker?.startsWith(fence) && info.trim() === '';
      if (closes) fence = undefined;
    } else if (marker && !(marker.startsWith('`') && info.includes('`'))) {
      fence = marker;
    } else {
      const heading = parseHeading(content);
      if (heading) {
        sections.push({
          kind: 'text',
          level: heading.level,
          ...(heading.title && { heading: heading.title }),
          text: leading + line,
        });
        leading = '';
        continue;
      }
    }
    const current = sections.at(-1);
    if (current) current.text += line;
    else if (line.trim() === '') leading += line;
    else {
      sections.push({ kind: 'text', text: leading + line });
      leading = '';
    }
  }

  if (leading !== '') {
    // Nothing but blank lines followed the metadata.
    if (metadata) metadata += leading;
    else sections.push({ kind: 'text', text: leading });
  }
  const numbered = [
    ...(metadata ? [{ index: 0, kind: 'metadata' as const, text: metadata }] : []),
    ...sections.map((section, i) => ({ index: i + 1, ...section })),
  ];
  let offset = 0;
  return numbered.map(({ text, ...section }) => {
    const placed = { ...section, offset, chars: text.length, text };
    offset += text.length;
    return placed;
  });
}
