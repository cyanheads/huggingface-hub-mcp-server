/**
 * @fileoverview The type of a dataset column in one line of text, and the names of the class labels in it, from the feature that the `datasets` library describes the column by. Covers every feature type the library publishes, and the two older ways it wrote a list.
 * @module services/huggingface-hub/feature-type
 */

import { isRecord } from '@cyanheads/mcp-ts-core/utils';

/** Levels of nesting that are read. Real columns were seen to have six. */
const MAX_DEPTH = 24;
/** Stands in a type for the levels below {@link MAX_DEPTH}. */
const TOO_DEEP = '…';

/** The names that the numbers of one class label stand for. */
export interface ClassLabels {
  /** The column, or the path to a field inside it. */
  column: string;
  /** In order: the first is 0. */
  names: string[];
}

/** A column's type and its class labels, of which nested fields can have several. */
interface ColumnType {
  labels: ClassLabels[];
  type: string;
}

/** Feature types whose name says everything, as a type is written. The others have a case of their own in {@link describeColumn}. */
const PLAIN_TYPES: ReadonlyMap<string, string> = new Map([
  ['Json', 'json'],
  ['Mesh', 'mesh'],
  ['Nifti', 'nifti'],
  ['Pdf', 'pdf'],
  ['Video', 'video'],
]);

const textOr = (fallback: string, value: unknown): string =>
  typeof value === 'string' ? value : fallback;

/** A type with what the feature adds to it, such as `audio (16000 Hz)`. */
const withDetail = (type: string, detail: unknown, unit = ''): string =>
  typeof detail === 'string' || typeof detail === 'number' ? `${type} (${detail}${unit})` : type;

/** A field name inside a type, quoted when it could be misread there. */
const fieldName = (name: string): string =>
  /^[^\s<>:,"]([^<>:,"\r\n]*[^\s<>:,"])?$/.test(name) ? name : JSON.stringify(name);

/** Every item as text, none left out, since the place of a label's name is its number. */
const toTexts = (items: readonly unknown[]): string[] =>
  items.map((item) => (typeof item === 'string' ? item : JSON.stringify(item)));

/** Whether an object is a struct, whose keys are field names. A field can itself be named `_type`, and then holds an object. */
const isStruct = (feature: unknown): feature is Record<string, unknown> =>
  isRecord(feature) && typeof feature._type !== 'string';

/** Whether the library reads a feature as its `List`. */
const isList = (feature: unknown): boolean =>
  isRecord(feature) &&
  (feature._type === 'List' || (feature._type === 'Sequence' && !isStruct(feature.feature)));

/**
 * Describes one column.
 *
 * @param name - The column's name, which starts the path of each label.
 * @param feature - What the `features` of a configuration hold for it.
 */
export function describeColumn(name: string, feature: unknown): ColumnType {
  const labels: ClassLabels[] = [];

  function list(kind: string, item: unknown, length: unknown, path: string, depth: number): string {
    const count = typeof length === 'number' && length >= 0 ? `, ${length} items` : '';
    return `${kind}<${describe(item, path, depth + 1)}${count}>`;
  }

  function struct(
    fields: Record<string, unknown>,
    path: string,
    typeOf: (field: unknown, path: string) => string,
  ): string {
    const parts = Object.entries(fields).map(
      ([field, value]) => `${fieldName(field)}: ${typeOf(value, `${path}.${field}`)}`,
    );
    return `struct<${parts.join(', ')}>`;
  }

  function describe(value: unknown, path: string, depth: number): string {
    if (depth > MAX_DEPTH) return TOO_DEEP;
    // The oldest way to write a list.
    if (Array.isArray(value)) return list('list', value[0], undefined, path, depth);
    if (isStruct(value)) {
      return struct(value, path, (field, at) => describe(field, at, depth + 1));
    }
    if (!isRecord(value)) return 'unknown';

    const kind = String(value._type);
    switch (kind) {
      case 'Value':
        return textOr('unknown', value.dtype);
      case 'ClassLabel':
        if (Array.isArray(value.names)) {
          labels.push({ column: path, names: toTexts(value.names) });
        }
        return 'class label';
      case 'List':
        return list('list', value.feature, value.length, path, depth);
      case 'LargeList':
        return list('large_list', value.feature, undefined, path, depth);
      case 'Sequence': {
        const { feature: item, length } = value;
        // The library reads a sequence of structs as a struct of lists, unless each field is a list already.
        return isStruct(item) && !Object.values(item).every(isList)
          ? struct(item, path, (field, at) => list('list', field, length, at, depth + 1))
          : list('list', item, length, path, depth);
      }
      case 'Array2D':
      case 'Array3D':
      case 'Array4D':
      case 'Array5D': {
        const shape = Array.isArray(value.shape) ? value.shape : [];
        // A dimension without a size varies from row to row.
        const sizes = shape.map((size) => (typeof size === 'number' ? size : '?')).join('x');
        return `array<${textOr('unknown', value.dtype)}, ${sizes}>`;
      }
      case 'Translation':
      case 'TranslationVariableLanguages': {
        const languages = Array.isArray(value.languages) ? toTexts(value.languages) : ['?'];
        // A row of the second kind can lack some of them, and hold several texts in one.
        return `translation<${kind === 'Translation' ? '' : 'any of '}${languages.join(', ')}>`;
      }
      case 'Audio':
        return withDetail('audio', value.sampling_rate, ' Hz');
      case 'Image':
        return withDetail('image', value.mode);
      case 'BioSequence':
        return withDetail('biological sequence', value.format);
      case 'BioStructure':
        return withDetail('biological structure', value.format);
      default:
        // A type added to the library since goes by its own name.
        return PLAIN_TYPES.get(kind) ?? kind;
    }
  }

  return { type: describe(feature, name, 1), labels };
}
