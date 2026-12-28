/**
 * @fileoverview The plain form of text pasted from a web page, a PDF, or a word processor, whose dashes and quotes are not the ones on a keyboard, and text without its accents. Unicode's own properties say what a dash and a quote are. Each function takes time linear in the length of the text.
 * @module services/huggingface-hub/plain-text
 */

/** A whole text in quotes. Which two marks make a pair differs between languages, so any two do. */
const QUOTED = /^\p{Quotation_Mark}(.*)\p{Quotation_Mark}$/su;

/** Writes every dash as `-`. */
export const plainDashes = (text: string): string => text.replace(/\p{Dash}/gu, '-');

/** Whether `text` holds a letter or digit of any script. A search for text without one either times out at the Hub, is ignored by it, or matches nothing. */
export const hasLetterOrDigit = (text: string): boolean => /[\p{L}\p{N}]/u.test(text);

/** `plain`, unless no letter or digit is left in it. Quotes alone would become a blank, which reads as unset. */
const unlessEmptied = (plain: string, written: string): string =>
  hasLetterOrDigit(plain) ? plain : written;

/** Reads one value, even an empty one after a filter prefix. */
export const unquoteValue = (text: string): string =>
  plainDashes(text).replace(QUOTED, '$1').trim();

/** Reads one value: dashes become `-`, and a pair of quotes around the whole of it is dropped. A quote inside stays. Text without a letter or digit is returned as it is. */
export const plainValue = (text: string): string => unlessEmptied(unquoteValue(text), text);

/** Reads words to search for: dashes become `-`, and every quote is dropped. Text without a letter or digit is returned as it is. */
export const plainWords = (text: string): string =>
  unlessEmptied(
    plainDashes(text)
      .replace(/\p{Quotation_Mark}/gu, '')
      .replace(/\s+/g, ' ')
      .trim(),
    text,
  );

/** Writes every quote as `'`. So is U+02BC, a letter by Unicode's reckoning, which some language names have for an apostrophe. */
export const plainQuotes = (text: string): string =>
  text.replace(/[\p{Quotation_Mark}\u02BC]/gu, "'");

/** Drops accents. Marks go before the normalization too, since sorting a long run of them takes quadratic time. */
export const withoutAccents = (text: string): string =>
  text.replace(/\p{M}/gu, '').normalize('NFD').replace(/\p{M}/gu, '');

/** Dataset and Space searches need plain Latin letters. Other scripts can lose letters or change spelling under NFD and mark removal. */
export const plainLatinWords = (text: string): string =>
  plainWords(text).replace(/\p{Script=Latin}\p{M}*/gu, withoutAccents);
