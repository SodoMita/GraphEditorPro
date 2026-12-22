declare const GepOpenTypeModule: {
  parse(data: ArrayBuffer, options?: any): any;
  earcut(data: ArrayLike<number>, holes?: ArrayLike<number> | null, dim?: number): number[];
  inflate(input: Uint8Array, output: Uint8Array): void;
};
type Translation = {
  en: string;
  ru: string;
  /** Any other supported locale (de, fr, es, pt, it, zh, ja, ko). */
  [lang: string]: string | undefined;
};

/** A bundle of translations for one additional locale, registered at load time. */
type LocaleBundle = {
  strings: Record<string, string>;
  dynamic: Record<string, string>;
  nouns: Record<string, readonly string[]>;
  /** Index selector for a counted noun: (n) => form index. Defaults to en-style. */
  pluralRule?: (n: number) => number;
  /** Separator between a count and its counted noun; CJK locales use "". */
  nounSep?: string;
};
type AnyRecord = Record<string, any>;

type GraphMode = 'select' | 'move' | 'node' | 'edge';
type SelectionTool = 'single' | 'rect' | 'brush' | 'lasso' | 'line' | 'polygon';
type SelectionCombine = 'replace' | 'add' | 'subtract';
type HitTestMode = 'any' | 'center';
type GizmoTool = 'move' | 'rotate' | 'scale' | 'rect';

interface Point {
  x: number;
  y: number;
}

interface ViewBox extends Point {
  w: number;
  h: number;
}

type CustomAttributeValue = string | number | boolean;

interface GraphNode extends Point {
  id: string;
  label: string;
  shape?: string;
  color?: string;
  type?: string;
  order?: number;
  width?: number;
  height?: number;
  strokeColor?: string;
  strokeSize?: number;
  strokeStyle?: string;
  labelColor?: string;
  labelSize?: number;
  labelPosition?: string;
  labelFont?: string;
  /** Values of user-defined customAttributes with scope 'node', keyed by attribute id. */
  custom?: Record<string, CustomAttributeValue>;
  [key: string]: any;
}

type EdgeDirection = 'directed' | 'mutual' | 'undirected';
interface GraphEdge {
  id: string;
  from: string;
  to: string;
  label: string;
  directed?: boolean | string; // legacy boolean, now string enum via direction
  direction?: EdgeDirection | string;
  type?: string;
  weight?: string;
  color?: string;
  strokeSize?: number;
  strokeStyle?: string;
  arrowSize?: number;
  labelColor?: string;
  labelSize?: number;
  labelFont?: string;
  /** Values of user-defined customAttributes with scope 'edge', keyed by attribute id. */
  custom?: Record<string, CustomAttributeValue>;
  [key: string]: any;
}

interface GraphSelection {
  nodes: string[];
  edges: string[];
}

// Every attr.name the importer reads as a built-in, per scope. A <key> whose
// name is in here feeds one of our fields, so it cannot be a definition.
type GraphmlSchema = { readNames: readonly (readonly [string, string])[] };
interface GraphState {
  title: string;
  mode: GraphMode;
  selectTool: SelectionTool;
  selectCombine: SelectionCombine;
  nextNode: number;
  nextEdge: number;
  nodes: GraphNode[];
  edges: GraphEdge[];
  /** `name` carries the original GraphML attr.name when it differs from the id
   *  (e.g. a definition re-created under a fresh id, where the exporter cannot
   *  use the id as the key name). Ids are stable in the editor, so graphs can
   *  match definitions across imports by their own id. */
  /** `origin` is the carried key id a definition was minted from, recorded so re-imports bind to the same property. */
  /** `scope` is 'graph' | 'node' | 'edge', or 'all' — one definition that
   *  applies on every scope (GraphML `for="all"`), storing values per scope
   *  under the same id. A legacy document may still carry one definition per
   *  scope instead; both shapes are valid and neither is migrated. */
  customAttributes: { id: string; scope: 'graph' | 'node' | 'edge' | 'all'; type: string; name?: string; origin?: string }[];
  /** Values of user-defined customAttributes with scope 'graph', keyed by attribute id. */
  graphCustom: Record<string, CustomAttributeValue>;
  selected: { type: 'node' | 'edge'; id: string } | null;
  selection: GraphSelection;
  settings: AnyRecord;
  viewBox: ViewBox;
  [key: string]: any;
}

interface I18nService {
  strings: Record<string, Translation>;
  dynamic: Record<string, Translation>;
  nouns: Record<string, Record<string, readonly string[]>>;
  current: string;
  /** doc_title applied last time and the one before it: while the document
   *  title equals either, it is still the default placeholder and follows a
   *  language switch instead of a hardcoded translation list. */
  lastDocTitle: string;
  prevDocTitle: string;
  /** Supported language codes in toggle order. */
  languages: string[];
  /** Self-name of each language, for the switch toast and the selector. */
  langNames: Record<string, string>;
  /** Which noun form a count selects, per language. */
  pluralRules: Record<string, (n: number) => number>;
  /** Count-to-noun separator per language (CJK locales use ""). */
  nounSep: Record<string, string>;
  t(key: string, params?: Record<string, unknown>): string;
  plural(count: unknown, forms: readonly string[]): string;
  applyAll(): void;
  /** Switch to a supported language code; false when unsupported, true when applied or already current. */
  setLang(lang: string): boolean;
  toggle(): void;
  load(): void;
  /** Merge a locale bundle (strings, dynamic, nouns, plural rule) at startup. */
  registerLocale(lang: string, locale: LocaleBundle): void;
}
