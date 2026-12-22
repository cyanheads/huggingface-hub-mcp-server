/**
 * @fileoverview Reads the README fixtures. Everything in this directory is trimmed from recorded Hugging Face Hub answers, with account names, author names, and the internal IDs and commits of renamed repositories replaced by synthetic ones. The JSON files are response bodies to import directly; each entry of `errors.json` and `success-headers.json` also works as a `ResponseInit`. `card-long.md` is adapted from the MIT-licensed README of openai/whisper-large-v3-turbo, with a made-up results table.
 * @module tests/fixtures/huggingface-hub/read-card
 */

import { readFileSync } from 'node:fs';

/** `short`: a metadata block and one paragraph without a heading. `long`: over 24,000 bytes, 15 headings, `#` comments inside code, no final line break. */
export const readCard = (name: 'long' | 'short'): string =>
  readFileSync(new URL(`./card-${name}.md`, import.meta.url), 'utf8');
