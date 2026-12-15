  // The ceiling is per FORMAT, because the formats differ by more than an order
  // of magnitude. An app-owned CSV export is the lossless one: its visible table
  // and its appendix both spell out the document, so a legal 3,000-node /
  // 8,000-edge graph with maximum-length labels, weights and custom values is
  // tens of megabytes of text while its JSON is a fraction of that. A single
  // 10 MiB cap therefore refused to re-import a file this app had just written
  // — the exact round-trip the lossless appendix exists for. JSON/DOT/GraphML
  // keep the tighter cap (they are foreign-input surfaces); CSV gets room for
  // the largest document the editor itself accepts, and the entity limits still
  // bound the work an import can create.
  const IMPORT_SIZE_LIMITS: Record<string, number> = {
    json: MAX_IMPORT_BYTES, dot: MAX_IMPORT_BYTES, graphml: MAX_IMPORT_BYTES,
    'edges-csv': MAX_CSV_IMPORT_BYTES, 'nodes-csv': MAX_CSV_IMPORT_BYTES, 'matrix-csv': MAX_CSV_IMPORT_BYTES,
  };
  const importSizeLimit = (format: string): number => IMPORT_SIZE_LIMITS[format] ?? MAX_IMPORT_BYTES;
  const importTooLarge = (format: string): Error => {
    const mb = Math.round(importSizeLimit(format) / 1024 / 1024);
    return new Error(I18N.t('import_too_large', {mb}));
  }
  // The size of the TEXT as the file would be written: the picker measures
  // `file.size` in UTF-8 bytes, so the text path has to measure the same thing.
  // Comparing `text.length` (UTF-16 code units) against a byte budget let a file
  // pass one check and fail the other purely on its script — a 3-byte-per-char
  // document was refused after the picker had accepted it.
  function importTextBytes(text: string): number {
    const BlobCtor = (globalThis as any).Blob;
    // A BOM and the UTF-8 encoding are applied by Blob, so this is the exact
    // number the picker would report for the same document saved with the same
    // encoding. Without Blob (very old engines) fall back to UTF-8 arithmetic.
    if(typeof BlobCtor === 'function') return utf8ByteLength(text);
    return utf8ByteLength(text);
  }
  // UTF-8 byte length without TextEncoder/Blob: surrogate pairs count 4,
  // anything above Latin-1 counts 3, Latin-1/ASCII counts 1.
  function utf8ByteLength(text: string): number {
    let bytes = 0;
    for(let i = 0; i < text.length; i++){
      const code = text.charCodeAt(i);
      if(code < 0x80) bytes += 1;
      else if(code < 0x800) bytes += 2;
      else if(code >= 0xd800 && code <= 0xdbff && i + 1 < text.length
        && text.charCodeAt(i + 1) >= 0xdc00 && text.charCodeAt(i + 1) <= 0xdfff){ bytes += 4; i++; }
      else bytes += 3;
    }
    return bytes;
  }
  function assertImportTextSize(text: string, format = 'json'): void {
    if(importTextBytes(text) > importSizeLimit(format)) throw importTooLarge(format);
  }

  // Four decimals of an INCH is 0.0001 in = 0.0072 px, which is finer than the
  // editor's own grid but not fine enough for every coordinate: a node at x=0.001
  // px rounds to 0, and two nodes 0.001 px apart collapse onto each other. Six
  // decimals keep a pixel exact to ~1e-6 px while still holding the trailing
  // zeros out of the file (0.5 stays "0.5"). The value is a DOT length in inches,
  // so the digits are meaningful, not noise.
  function fmtCoord(v){ return (Math.round(v * 1e6) / 1e6).toString(); }

  // Spreadsheet apps execute a cell that starts with =, +, @, tab or CR as a
  // formula. Graph labels and weights are user/import-controlled text, so a
  // malicious .json could otherwise run code on the exporter's machine when the
  // CSV is opened in Excel/Sheets. Prefix such cells with an apostrophe (the
  // standard mitigation) while leaving plain numbers — including negative
  // coordinates — untouched so the CSV stays usable.
  function formulaLikeText(v: string): boolean {
    return /^[=+@\t\r]/.test(v) || (/^-/.test(v) && !/^-\s*\d/.test(v));
  }
  // A leading apostrophe is the spreadsheet "this is text" marker, so the guard
  // has to escape a value that itself starts with one. Guarding exactly the
  // values that would otherwise be read back as guarded makes the encoding
  // reversible: '=1+1 is exported as ''=1+1 and still means '=1+1 on import.
  function needsFormulaGuard(v: string): boolean {
    // Iterative on purpose: a cell may carry thousands of leading apostrophes,
    // and recursing once per apostrophe overflowed the stack (the import was
    // caught and reported, but it never loaded). Equivalent to "a value needs
    // the guard when it is formula-like after stripping any escaped
    // apostrophes".
    let i = 0;
    while(i < v.length && v.charCodeAt(i) === 39 /* ' */) i++;
    return formulaLikeText(i === 0 ? v : v.slice(i));
  }
  function csvCell(v){
    v = String(v ?? '');
    if(needsFormulaGuard(v)) v = "'" + v;          // spreadsheet formula guard
    return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g,'""') + '"' : v;
  }
  // Inverse of the guard above: a label that really starts with "=", "+", "@"
  // or "-x" is exported as '=... so spreadsheets keep it as text, and reading
  // the file back (our import, or Excel/LibreOffice "save as CSV") drops that
  // one marker again. The marker is only removed when what follows would itself
  // have been guarded, so a label that genuinely starts with an apostrophe
  // survives the round-trip.
  function csvUnescapeCell(v: string): string {
    if(v[0] === "'" && needsFormulaGuard(v.slice(1))) return v.slice(1);
    return v;
  }
  function rowsToCsv(rows){ return '\ufeff' + rows.map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n'; }

  // === Configurable CSV document sections ===============================
  //
  // CSV has no rigid schema (RFC 4180 is informational), so the app defines
  // its own dialect: the familiar table comes FIRST, unchanged, and optional
  // extra rows/columns/cells follow it. The export preview lets the user keep
  // every section (the default: a complete, lossless document), keep only a
  // spreadsheet-clean grid, or keep an arbitrary subset.
  //
  // Values are JSON in CSV cells, preserving types AND field presence. The
  // version and every section marker share a per-export nonce, so marker-like
  // labels, weights or custom keys cannot split the appendix. Two-cell marker
  // rows written by the previous build remain readable for compatibility.
  //
  // A file WITHOUT an appendix is a partial/foreign CSV and uses the legacy
  // readers. A file WITH only some sections is a patch: importing it restores
  // exactly those parts of the current graph and leaves the rest untouched.
  // Below this many characters the preview note reparses synchronously (it is
  // instant and the note is what explains the box); above it the parse is
  // deferred to idle time, because a legal document can be tens of megabytes.
  const NOTE_FULL_PARSE_CHARS = 128 * 1024;
  const CSV_DOC_MARKER = '#GEP-CSV';
  const CSV_DOC_VERSION = '2';
  const CSV_DOC_SECTIONS = ['meta','settings','graphCustom','attributes','nodes','edges'];
  const CSV_DOC_META_KEYS = ['title','mode','selectTool','selectCombine','nextNode','nextEdge','viewBox'];
  const CSV_EXPORT_LABEL_KEYS: Record<string, string> = {
    meta: 'csv_export_meta', settings: 'csv_export_settings',
    graphCustom: 'csv_export_graph_custom', attributes: 'csv_export_attributes',
    nodes: 'csv_export_nodes', edges: 'csv_export_edges',
  };
  const CSV_SECTION_LABEL_KEYS: Record<string, string> = {
    meta: 'csv_section_meta', settings: 'csv_section_settings',
    graphCustom: 'csv_section_graph_custom', attributes: 'csv_section_attributes',
    nodes: 'csv_section_nodes', edges: 'csv_section_edges',
  };
  type CsvSection = { header: string[]; rows: string[][] };
  type CsvAppendixState = 'none' | 'invalid' | 'partial' | 'complete';
  // `damage` explains WHY an appendix is invalid, so the message can name the
  // real problem: a truncated file, a damaged header, or a marker-only stub.
  type CsvAppendixDamage = 'truncated' | 'rows' | 'empty' | null;
  type CsvAppendixInfo = { state: CsvAppendixState; sections: Map<string, CsvSection> | null; names: string[]; damage: CsvAppendixDamage; section?: string };

  function csvExportSections(): Set<string> { return new Set(CSV_DOC_SECTIONS); }
  function csvDocNonce(): string {
    const c = globalThis.crypto as Crypto | undefined;
    const token = c && typeof c.randomUUID === 'function'
      ? c.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    return `gep-${token}`;
  }
  function csvJsonCell(value: unknown): string {
    return value === undefined ? '' : JSON.stringify(value);
  }
  function csvDocumentRows(selected: Set<string>): unknown[][] {
    const names = CSV_DOC_SECTIONS.filter(name => selected.has(name));
    if(!names.length) return [];                 // spreadsheet-clean grid only
    const nonce = csvDocNonce();
    // Same payload as the native JSON export, including graphBounds() for the
    // recorded extent. Camera/selection are UI state (the sanitizer clears
    // them on every import), so they are not part of the document.
    const doc = JSON.parse(snapshot()) as AnyRecord;
    doc.viewBox = graphBounds();
    // `snapshot()` is the history/autosave shape and deliberately omits the graph
    // custom values (they live in `state`, not in a snapshot), so the appendix has
    // to read the live document for them — otherwise a complete export silently
    // dropped them and a paste of another document lost them.
    doc.graphCustom = state.graphCustom;
    // The appendix is a FILE: it crosses the same boundary JSON does, so a
    // definition's identity is written in the injected wire spelling and decoded
    // again on import (see decodeCsvAppendixIdentities). Writing the raw internal
    // token — which contains U+0001 — made a crafted CSV able to hand the importer
    // a token it never minted: the definitions were treated as this build's own
    // and merged onto the host's, overwriting values.
    const attributes = (Array.isArray(doc.customAttributes) ? doc.customAttributes : [])
      .map(attribute => isRecord(attribute) && typeof (attribute as AnyRecord).origin === 'string'
        ? { ...(attribute as AnyRecord), origin: originForWire((attribute as AnyRecord).origin) }
        : attribute);
    const source = (name: string) => {
      if(name === 'settings') return doc.settings;
      if(name === 'graphCustom') return doc.graphCustom;
      if(name === 'attributes') return attributes;
      if(name === 'nodes') return Array.isArray(doc.nodes) ? doc.nodes : [];
      if(name === 'edges') return Array.isArray(doc.edges) ? doc.edges : [];
      return null;
    };
    // Counts are appended LAST, and only for a COMPLETE export: see
    // csvDocumentRowCounts. `written` is filled by emitSection so the trailer can
    // never disagree with the rows that were actually written.
    const written: Array<[string, number]> = [];
    const rows = emitCsvSections(nonce, emitSection => {
      for(const name of names){
        const meta = source(name);
        written.push([name, emitSection(name, name === 'meta' ? doc : meta)]);
      }
    });
    if(names.length === CSV_DOC_SECTIONS.length) rows.push(...csvDocumentRowCounts(nonce, written));
    return rows;
  }
  // The section writer, shared by the export and by the row-count trailer so the
  // two can never drift apart: a section is `marker`, then either a `key,value`
  // header (maps and meta) or the union of every record's keys (tables).
  function emitCsvSections(nonce: string,
    fill: (emitSection: (name: string, data: unknown) => number) => void): unknown[][] {
    const has = (o: AnyRecord, k: string) => Object.prototype.hasOwnProperty.call(o, k);
    const rows: unknown[][] = [[CSV_DOC_MARKER, CSV_DOC_VERSION, nonce]];
    const emitSection = (name: string, data: unknown): number => {
      const isMap = name === 'settings' || name === 'graphCustom' || name === 'meta' || name === CSV_INTEGRITY_SECTION;
      if(isMap){
        rows.push([CSV_DOC_MARKER, name, nonce], ['key','value']);
        if(!isRecord(data)) return 0;
        const keys = name === 'meta' ? CSV_DOC_META_KEYS.filter(key => has(data, key)) : Object.keys(data);
        for(const key of keys) rows.push([key, csvJsonCell((data as AnyRecord)[key])]);
        return keys.length;
      }
      const records = Array.isArray(data) ? data.filter(isRecord) : [];
      const keys: string[] = [];
      for(const rec of records) for(const key of Object.keys(rec)) if(!keys.includes(key)) keys.push(key);
      // A section with no records still needs a header row: a zero-cell row would
      // become a blank line and lose the section's place.
      const header = keys.length ? keys : ['_empty'];
      rows.push([CSV_DOC_MARKER, name, nonce], header);
      for(const rec of records) rows.push(header.map(key => has(rec, key) ? csvJsonCell(rec[key]) : ''));
      return records.length;
    };
    fill(emitSection);
    return rows;
  }
  // How many rows each section HOLDS, stated by the file. A reader handed a cut
  // copy can then tell what is missing, which is the only way to notice a cut
  // that falls between rows — a cut row is short, but a cut FILE simply ends.
  function csvDocumentRowCounts(nonce: string, written: Array<[string, number]>): unknown[][] {
    const rows: unknown[][] = [[CSV_DOC_MARKER, CSV_INTEGRITY_SECTION, nonce], ['key','value']];
    for(const [name, count] of written) rows.push([name, String(count)]);
    return rows;
  }
  function csvWithDocument(rows: unknown[][], selected: Set<string> = csvExportSections()): string {
    const appendix = csvDocumentRows(selected);
    const text = rowsToCsv(appendix.length ? [...rows, ...appendix] : rows);
    // A file the app cannot read back is worse than a file it admits is too
    // big: the round-trip is the whole point of the lossless appendix. No fixed
    // ceiling covers every wide document (2,000 definitions across 3,000 nodes
    // has no meaningful upper bound), so the export says so instead of writing a
    // CSV that the import will refuse.
    if(text.length > MAX_CSV_IMPORT_BYTES){
      toast(I18N.t('csv_export_too_large', {mb: Math.round(MAX_CSV_IMPORT_BYTES / 1024 / 1024)}));
    }
    return text;
  }
  function csvOrderedSectionNames(names: string[]): boolean {
    let last = -1;
    for(const name of names){
      const index = CSV_DOC_SECTIONS.indexOf(name);
      if(index <= last) return false;          // unknown, duplicate or out of order
      last = index;
    }
    return true;
  }
  // Accept both the current three-cell (nonce) markers and the older two-cell
  // markers, so CSV files saved by the previous build remain lossless.
  function csvVersionRow(row: string[]): { nonce: string; legacy: boolean } | null {
    if(row[0] !== CSV_DOC_MARKER || row[1] !== CSV_DOC_VERSION) return null;
    if(row.length === 3 && typeof row[2] === 'string' && row[2].startsWith('gep-')) return {nonce: row[2], legacy: false};
    if(row.length === 2) return {nonce: '', legacy: true};
    return null;
  }
  function csvSectionName(row: string[], nonce: string): string | null {
    // The integrity trailer is a section too, even though it is not part of the
    // document: it has to be recognised as a marker or the splitter would swallow
    // it as a data row of whatever section precedes it (and then every such row
    // would look like a truncated one).
    if(row[0] !== CSV_DOC_MARKER || !(CSV_DOC_SECTIONS.includes(row[1]) || row[1] === CSV_INTEGRITY_SECTION)) return null;
    if(nonce ? row.length === 3 && row[2] === nonce : row.length === 2) return row[1];
    return null;
  }
  // Score candidates instead of taking the first/last marker: an old two-cell
  // file can contain marker-shaped DATA rows, and the real boundary is the one
  // with the most ordered section markers (and a nonce wins over legacy).
  //
  // `complete = true` is the strict question ("does this file hold every
  // section?"): it only accepts a candidate carrying all of them. The lenient
  // form is used for splitting, and it has to stay lenient enough to notice a
  // truncated appendix (see the legacy check below) without mistaking ordinary
  // data for one.
  function csvAppendixStart(rows: string[][], complete = false): number {
    let best = -1, bestScore = -1;
    for(let start = 0; start < rows.length; start++){
      const version = csvVersionRow(rows[start]);
      if(!version) continue;
      const names: string[] = [];
      for(let i = start + 1; i < rows.length; i++){
        const name = csvSectionName(rows[i], version.nonce);
        // The integrity trailer is not a document section, so it must not be
        // counted as one here (it would break the ordering test and hide the
        // whole appendix from the reader).
        if(name && name !== CSV_INTEGRITY_SECTION) names.push(name);
      }
      // A nonce'd version row can only have been written by this build, so a
      // nonce with no sections after it is a TRUNCATED appendix (an error), not
      // data. A legacy two-cell row is ambiguous: `#GEP-CSV,2` is also a
      // legitimate grid row for a node labelled `#GEP-CSV` with a weight of 2,
      // and the previous build always wrote section rows after its marker. So
      // only the nonce'd form is recognised without sections.
      if(!names.length && version.legacy) continue;
      if(names.length && !csvOrderedSectionNames(names)) continue;
      if(complete && names.length !== CSV_DOC_SECTIONS.length) continue;
      const score = (version.nonce ? 1000 : 0) + names.length * 10 + (names.length === CSV_DOC_SECTIONS.length ? 100 : 0);
      if(score > bestScore){ bestScore = score; best = start; }
    }
    return best;
  }
  // A quoted marker is valid CSV: a spreadsheet may save `"#GEP-CSV","2",…`
  // and it means exactly what the bare cells mean. Testing the RAW text missed
  // those files, so a quoted partial appendix skipped the file-import
  // confirmation and replaced nodes/edges without asking. Decide on parsed rows
  // only — the same rows the importer uses — so detection and import cannot
  // disagree about what the file is.
  function csvAppendixInfo(input: string | string[][]): CsvAppendixInfo {
    // Accepting parsed rows lets a caller that has ALREADY parsed the CSV (the
    // preview's input handler runs on every keystroke) reuse that work instead
    // of paying for a second full parse.
    const parseState: { openQuote?: boolean } = {};
    const rows = typeof input === 'string' ? parseCsv(input, null, parseState) : input;
    const parts = splitCsvDocument(rows);
    if(!parts.sections) return {state: 'none', sections: null, names: [], damage: null};
    const names = CSV_DOC_SECTIONS.filter(name => parts.sections!.has(name));
    // No recognizable sections, yet csvAppendixStart still found a boundary:
    // only a nonce'd marker reaches here that way, i.e. our own appendix lost
    // its sections. Report it instead of applying the file as a plain CSV.
    if(!names.length) return {state: 'invalid', sections: parts.sections, names: [], damage: 'empty'};
    // A complete appendix is a whole document: refuse it if it is cut or
    // damaged, because applying it REPLACES the host graph and would silently
    // drop whatever the damage hid. A partial appendix is a patch — it touches
    // only the sections it carries, and a damaged section is caught at the
    // boundary below instead (importCsvDocument), so the shape check runs there
    // too and this one decides what the message says.
    const shortSection = csvShortSection(parts.sections);
    // A COMPLETE appendix is a whole document and must be provably whole: this
    // build writes a row-count trailer for exactly that, and a nonce on the
    // markers proves the file came from this build. A legacy (nonce-less) file
    // is exempt, as are partial patches, which have no such expectation.
    const versionRow = csvAppendixStart(rows, false);
    const hasNonce = versionRow >= 0 && !(csvVersionRow(rows[versionRow])?.legacy ?? true);
    const requireCounts = names.length === CSV_DOC_SECTIONS.length && hasNonce;
    const problem = parseState.openQuote ? 'quote' : csvSectionProblem(parts.sections, requireCounts) || (shortSection ? 'row' : null);
    if(problem){
      return {state: 'invalid', sections: parts.sections, names,
        damage: problem === 'quote' || shortSection ? 'truncated' : 'rows',
        // Named for the message; a cut inside a quoted cell gives no section.
        section: shortSection || undefined};
    }
    if(names.length === CSV_DOC_SECTIONS.length) return {state: 'complete', sections: parts.sections, names, damage: null};
    return {state: 'partial', sections: parts.sections, names, damage: null};
  }
  // The nonce of the first version marker in a text, '' when there is none.
  function csvAppendixNonce(text: string): string {
    const rows = parseCsv(text);
    const start = csvAppendixStart(rows, false);
    return start < 0 ? '' : (csvVersionRow(rows[start])?.nonce || '');
  }
  function csvSectionLabels(names: string[]): string {
    return names.map(name => I18N.t(CSV_SECTION_LABEL_KEYS[name] || name)).join(', ');
  }
  // Editing the preview text means the user is authoring a plain CSV; the
  // appendix would otherwise override their edits, so it is dropped. Slice at
  // the parsed row's ORIGINAL text offset, preserving BOM/CRLF and quoted
  // newlines in the visible table exactly.
  function stripCsvDocument(text: string): string {
    const starts: number[] = [];
    const rows = parseCsv(text, starts);
    const start = csvAppendixStart(rows, false);
    return start < 0 ? text : text.slice(0, starts[start]);
  }
  // A truncated appendix used to import as a complete document: section
  // completeness was decided by the markers alone, and `csvSectionRecords` left
  // a cut-off JSON cell out of the record. A CSV cut anywhere between two
  // markers — inside the last row, or between rows — therefore replaced the
  // host graph with the rows that survived and reported success, losing
  // whatever the cut removed with no warning at all.
  //
  // Two facts about the writer make truncation decidable without guessing:
  //   * table sections always write a header row, and map/meta sections always
  //     write `key,value`. A section whose first row is neither was cut before
  //     its header.
  //   * every row of a table section has at least as many cells as the header
  //     (the writer maps the header over each record). A short row is a row cut
  //     in half.
  // Together with an unterminated quoted cell these cover cuts in a value, in a
  // structural cell, in a header, and between rows.
  type CsvSectionProblem = 'header' | 'row' | 'quote';
  // Which sections the file says it holds. Only an APPENDED trailer inside a
  // complete appendix is trusted: on a partial/patch file the same marker row is
  // ordinary data (a matrix node labelled `#GEP-CSV`), and a hand-written CSV
  // must not be able to switch the check on for itself.
  const CSV_INTEGRITY_SECTION = '#GEP-CSV-counts';
  function csvDeclaredCounts(sections: Map<string, CsvSection>): Map<string, number> | null {
    const section = sections.get(CSV_INTEGRITY_SECTION);
    const out = new Map<string, number>();
    if(!section) return null;
    for(const cells of section.rows){
      const name = String(cells[0] ?? '').trim();
      const raw = String(cells[1] ?? '').trim();
      if(!name || !/^\d+$/.test(raw)) continue;
      out.set(name, Number(raw));
    }
    return out.size ? out : null;
  }
  // A header row can never itself be a marker: the reader would have consumed it
  // as one, which means a file whose header was cut to look like a marker lost
  // its header. Nonce-agnostic on purpose — the check must hold for files written
  // by the previous build too, whose markers carry no nonce.
  const looksLikeSectionMarker = (row: string[]) => row[0] === CSV_DOC_MARKER
    && (CSV_DOC_SECTIONS.includes(row[1]) || row[1] === CSV_INTEGRITY_SECTION);
  function csvSectionHeaderOk(name: string, header: string[]): boolean {
    if(looksLikeSectionMarker(header)) return false;
    if(name === 'settings' || name === 'graphCustom' || name === 'meta' || name === CSV_INTEGRITY_SECTION)
      return header.length >= 2 && header[0] === 'key' && header[1] === 'value';
    // A table section always has a header; `_empty` is the writer's marker for
    // one that has no records, and is a perfectly good header. An empty header
    // means the row that should have been the header is blank, which only a cut
    // can produce: every exporter writes a non-empty first row.
    return header.length > 0 && header.some(cell => cell !== '');
  }
  function csvSectionProblem(sections: Map<string, CsvSection>, requireCounts = false): CsvSectionProblem | null {
    for(const [name, section] of sections){
      // The trailer is checked too: a file cut inside it leaves a header-less
      // section, and skipping the check there was how a cut that removed only
      // the trailer's body still looked intact.
      if(!csvSectionHeaderOk(name, section.header)) return 'header';
      const width = section.header.length;
      for(const row of section.rows) if(row.length < width) return 'row';
    }
    // This build always states the row counts of a complete, nonce-bearing
    // export, so their absence means the file was cut at (or before) its end —
    // not that it came from an older build, whose markers carry no nonce. A file
    // that DOES carry them must list every section it holds, or the trailer
    // itself is incomplete.
    if(requireCounts && sections.size && !csvDeclaredCounts(sections)) return 'row';
    const declared = csvDeclaredCounts(sections);
    if(declared){
      for(const name of sections.keys())
        if(name !== CSV_INTEGRITY_SECTION && !declared.has(name)) return 'row';
    }
    return null;
  }
  // The section the file says has more rows than arrived — named so the message
  // can point at the cut instead of describing the appendix in general.
  function csvShortSection(sections: Map<string, CsvSection>): string | null {
    const declared = csvDeclaredCounts(sections);
    if(!declared) return null;
    for(const [name, count] of declared){
      if(name === CSV_INTEGRITY_SECTION) continue;
      if((sections.get(name)?.rows.length ?? 0) < count) return name;
    }
    return null;
  }
  function splitCsvDocument(rows: string[][]): { main: string[][]; sections: Map<string, CsvSection> | null } {
    const start = csvAppendixStart(rows, false);
    if(start < 0) return { main: rows, sections: null };
    const version = csvVersionRow(rows[start]);
    const nonce = version?.nonce || '';
    const isMarker = (row: string[]) => !!csvSectionName(row, nonce);
    const sections = new Map<string, CsvSection>();
    // Rows before the first section marker of a nonce'd appendix are tolerated
    // (and checked as a header-only section) so damage there is reported rather
    // than silently skipped.
    for(let i = start + 1; i < rows.length; ){
      if(!isMarker(rows[i])){ i++; continue; }
      const name = rows[i][1]; i++;
      const header = rows[i] || []; i++;
      const data: string[][] = [];
      while(i < rows.length && !isMarker(rows[i])) data.push(rows[i++]);
      // A repeated section marker continues the section rather than replacing
      // it. Plain overwriting kept only the rows after the LAST marker, so a
      // file with an extra marker row in the middle of a section silently lost
      // everything above it — and the tail then still matched the writer's row
      // count, which is precisely how a cut file could pass the integrity check.
      const existing = sections.get(name);
      if(existing && CSV_DOC_SECTIONS.includes(name)) sections.set(name, {header: existing.header, rows: [...existing.rows, ...data]});
      else sections.set(name, {header, rows: data});
    }
    return { main: rows.slice(0, start), sections };
  }
  function csvSectionRecords(sections: Map<string, CsvSection>, name: string): AnyRecord[] {
    const section = sections.get(name);
    if(!section || section.header[0] === '_empty') return [];
    const out: AnyRecord[] = [];
    for(const cells of section.rows){
      const rec: AnyRecord = Object.create(null);
      section.header.forEach((key, i) => {
        const cell = cells[i] ?? '';
        if(!cell) return;                       // absent field
        try { rec[key] = JSON.parse(cell); } catch { /* malformed cell: leave it absent */ }
      });
      out.push(rec);
    }
    return out;
  }
  function csvSectionMap(sections: Map<string, CsvSection>, name: string): AnyRecord {
    // Map sections use `key,value` rows: the key is plain CSV text (it can be
    // a user-defined attribute id, so it must not be JSON-parsed) while the
    // value is JSON. An absent value cell means the key was not stored.
    const out: AnyRecord = Object.create(null);
    const section = sections.get(name);
    if(!section) return out;
    for(const cells of section.rows){
      const key = cells[0] ?? '', raw = cells[1] ?? '';
      if(!key || !raw) continue;
      try { out[key] = JSON.parse(raw); } catch { /* malformed: leave it absent */ }
    }
    return out;
  }
  // `baseline` is the current document for a partial appendix (patch mode);
  // null means every section is present and the payload is a complete file.
  // Every custom-attribute identity in an appendix arrives from a file, so it
  // is FOREIGN input exactly like a JSON document: the wire spelling decodes, and
  // a raw marker-shaped string is re-tagged with a fresh fingerprint instead of
  // being trusted. The previous code marked the whole payload `internal`, which
  // skipped the merge/rebind path *and* let a hand-written token claim an
  // existing definition's identity — the definitions then merged onto the host's
  // and one property's values overwrote the other's.
  function decodeCsvAppendixIdentities(records: AnyRecord[]): AnyRecord[] {
    return records.map(record => isRecord(record) && typeof (record as AnyRecord).origin === 'string'
      ? { ...(record as AnyRecord), origin: originFromForeign((record as AnyRecord).origin) }
      : record);
  }
  function csvDocumentPayload(sections: Map<string, CsvSection>, baseline: AnyRecord | null = null): AnyRecord | null {
    const names = CSV_DOC_SECTIONS.filter(name => sections.has(name));
    if(!names.length) return null;
    const payload: AnyRecord = baseline ? {...baseline} : Object.create(null);
    if(sections.has('nodes')) payload.nodes = csvSectionRecords(sections, 'nodes');
    if(sections.has('edges')) payload.edges = csvSectionRecords(sections, 'edges');
    if(sections.has('attributes')) payload.customAttributes = decodeCsvAppendixIdentities(csvSectionRecords(sections, 'attributes'));
    if(sections.has('graphCustom')) payload.graphCustom = csvSectionMap(sections, 'graphCustom');
    if(sections.has('settings')) payload.settings = csvSectionMap(sections, 'settings');
    if(!baseline){
      payload.nodes ??= [];
      payload.edges ??= [];
      payload.customAttributes ??= [];
      payload.graphCustom ??= Object.create(null);
      payload.settings ??= Object.create(null);
    }
    const meta = csvSectionMap(sections, 'meta');
    for(const key of CSV_DOC_META_KEYS)
      if(Object.prototype.hasOwnProperty.call(meta, key)) payload[key] = meta[key];
    return payload;
  }
  // A patch changes only the sections it carries. The replacement path is a
  // whole-document load: it fits the camera to the graph and clears the
  // selection, so a settings-only patch used to jump the user's view and
  // deselect their node although neither the view nor the selection was in the
  // file. A patch therefore keeps the camera and the selection, filtered to
  // whatever still exists. The `meta` section records the document's extent
  // (for parity with the JSON export), not the user's current viewpoint, and a
  // whole-document import fits the view anyway — so no patch moves the camera.
  function restorePatchView(before: { viewBox: ViewBox; selected: any; selection: { nodes: string[]; edges: string[] } }){
    const nodeIds = new Set(state.nodes.map(n => n.id));
    const edgeIds = new Set(state.edges.map(e => e.id));
    const selection = {
      nodes: before.selection.nodes.filter(id => nodeIds.has(id)),
      edges: before.selection.edges.filter(id => edgeIds.has(id)),
    };
    const primary = before.selected;
    state.selection = selection;
    state.selected = primary && ((primary.type === 'node' && nodeIds.has(primary.id)) || (primary.type === 'edge' && edgeIds.has(primary.id)))
      ? primary
      : selection.nodes.length ? {type: 'node', id: selection.nodes[0]}
      : selection.edges.length ? {type: 'edge', id: selection.edges[0]}
      : null;
    state.viewBox = before.viewBox;
    applyCamera();
    invalidateSelectionCache();
    queueRender(true, true);
    saveSoon();
  }
  // Absent marker -> legacy partial CSV. Present but empty -> error. Complete
  // -> replace/append as before. Subset -> patch only those sections into the
  // current graph; Append is ignored because it would duplicate the host data.
  function csvDamageMessage(damage: CsvAppendixDamage, section?: string): string {
    if(damage === 'truncated') return I18N.t('csv_appendix_truncated', {sections: section ? csvSectionLabels([section]) : '—'});
    if(damage === 'rows') return I18N.t('csv_appendix_rows_mismatch');
    return I18N.t('csv_document_incomplete');
  }
  function importCsvDocument(sections: Map<string, CsvSection> | null, append: boolean): 'absent' | 'invalid' | 'imported' {
    if(!sections) return 'absent';
    const names = CSV_DOC_SECTIONS.filter(name => sections.has(name));
    if(!names.length){
      toast(I18N.t('import_failed', {msg: I18N.t('csv_document_incomplete')}));
      return 'invalid';
    }
    // A DAMAGED appendix never reaches the document. The state check above
    // already refused a cut complete file, but a patch is applied too, and its
    // section-shape problem is caught here so every caller is covered — the
    // preview, clipboard paste and file import all funnel through this function.
    const problem = csvSectionProblem(sections, names.length === CSV_DOC_SECTIONS.length);
    const shortSection = csvShortSection(sections);
    if(problem || shortSection){
      const damage: CsvAppendixDamage = shortSection || problem === 'quote' ? 'truncated' : 'rows';
      toast(I18N.t('import_failed', {msg: csvDamageMessage(damage, shortSection || undefined)}));
      return 'invalid';
    }
    // A section with MORE rows than declared is not truncation (nothing was
    // lost), but the counts cannot be trusted for the rest of the file either,
    // so the reader is told they were ignored rather than left believing them.
    const declared = csvDeclaredCounts(sections);
    if(declared && [...declared].some(([name, count]) => name !== CSV_INTEGRITY_SECTION
      && (sections.get(name)?.rows.length ?? 0) !== count))
      toast(I18N.t('csv_declared_count_ignored'));
    const complete = names.length === CSV_DOC_SECTIONS.length;
    let baseline: AnyRecord | null = null;
    let effectiveAppend = append;
    let before: { viewBox: ViewBox; selected: any; selection: { nodes: string[]; edges: string[] } } | null = null;
    if(!complete){
      before = {
        viewBox: {...currentCamera()},
        selected: state.selected ? {...state.selected} : null,
        selection: {nodes: [...state.selection.nodes], edges: [...state.selection.edges]},
      };
      baseline = JSON.parse(snapshot()) as AnyRecord;
      baseline.viewBox = graphBounds();
      effectiveAppend = false;
    }
    const payload = csvDocumentPayload(sections, baseline);
    if(!payload){
      toast(I18N.t('import_failed', {msg: I18N.t('csv_document_incomplete')}));
      return 'invalid';
    }
    // The appendix crosses a file boundary like any other import: its identities
    // are decoded above and the definition merge/rebind runs, so a definition can
    // no longer claim the host's identity by carrying its token. (`internal`
    // remains for truly in-process payloads; a CSV is not one of them.)
    importGraphData(payload, complete ? 'CSV' : 'CSV sections', effectiveAppend, false);
    // Restore FIRST, then record the history entry: `snapshot()` carries the
    // camera and the selection, so the entry `importGraphData` already pushed
    // described the state the patch produced (cleared selection, fitted view).
    // Undo put the pre-patch state back, and REDO then replayed that stale
    // entry — the user's selection and view disappeared on redo even though the
    // patch itself had preserved them. Amending the top entry replaces that
    // description with the state the user actually sees.
    if(before) restorePatchView(before);
    if(before && !effectiveAppend) amendHistoryEntry();
    return 'imported';
  }
  // Style columns come from the resolved visual, like every other exporter: a
  // value the edge leaves unset is inherited from the edge defaults or its type
  // style, and writing the raw field would record a blank and lose it on import.
  function edgeCsv(selected: Set<string> = csvExportSections()){
    const rows: unknown[][] = [['id','source_id','source_label','target_id','target_label','weight','directed','label','type','color','stroke_size','stroke_style','arrow_size','label_color','label_size']];
    for(const e of state.edges){
      const a = nodeById(e.from), b = nodeById(e.to), v = edgeVisual(e);
      rows.push([e.id, e.from, a?.label||'', e.to, b?.label||'', e.weight, edgeDirection(e), e.label,
        v.type || '', v.color || '', v.strokeSize ?? '', v.strokeStyle || '', v.arrowSize ?? '',
        v.labelColor || '', v.labelSize ?? '']);
    }
    return csvWithDocument(rows, selected);
  }
  // A node carries far more than position and fill colour, and a CSV that only
  // wrote those silently reset the rest on re-import. The columns are the same
  // properties every other format writes, read from the resolved visual so an
  // inherited value is recorded rather than a blank. Columns are appended after
  // the original eight, so a file made by an older build still imports, and a
  // reader that only knows the first eight still finds them where they were.
  const NODE_CSV_COLUMNS = ['order','id','label','x','y','shape','color','type',
    'width','height','stroke_color','stroke_size','stroke_style',
    'label_color','label_size','label_position','label_font'];
  function nodeCsv(selected: Set<string> = csvExportSections()){
    const sorted = state.nodes.toSorted((a,b) => (a.order ?? 0) - (b.order ?? 0));
    return csvWithDocument([NODE_CSV_COLUMNS, ...sorted.map(n => {
      const v = nodeVisual(n);
      return [n.order ?? 0, n.id, n.label, fmtCoord(n.x), fmtCoord(n.y), v.shape || '', v.color || '', v.type || '',
        v.width ?? '', v.height ?? '', v.strokeColor || '', v.strokeSize ?? '', v.strokeStyle || '',
        v.labelColor || '', v.labelSize ?? '', v.labelPosition || '', v.labelFont || ''];
    })], selected);
  }
  // The visible grid is an ordinary adjacency matrix: weights only, with an
  // undirected or mutual edge written into BOTH mirror cells so a reader sees
  // it from either end. Spreadsheets stay happy because the first rows never
  // change. Optional document sections (see csvDocumentRows) make an
  // all-sections export/import round-trip lossless; unchecked sections leave
  // a clean grid or a patch, and the grid alone remains ambiguous — which is
  // why matrixImportMode() exists for hand-written / third-party matrices.
  function matrixCsv(selected: Set<string> = csvExportSections()){
    const sorted = state.nodes.toSorted((a,b) => (a.order ?? 0) - (b.order ?? 0));
    const index = new Map(sorted.map((node, position) => [node.id, position]));
    const sparseRows = Array.from({length:sorted.length}, () => new Map());
    for(const edge of state.edges){
      const from = index.get(edge.from), to = index.get(edge.to); if(from == null || to == null) continue;
      const weight = (edge.weight != null && edge.weight !== '') ? edge.weight : '';
      if(!sparseRows[from].has(to)) sparseRows[from].set(to, []);
      sparseRows[from].get(to).push(weight);
      if((edgeIsUndirected(edge) || edgeDirection(edge)==='mutual') && from !== to){
        if(!sparseRows[to].has(from)) sparseRows[to].set(from, []);
        sparseRows[to].get(from).push(weight);
      }
    }
    const rows: unknown[][] = [['', ...sorted.map(node => node.label)]];
    sorted.forEach((node, rowIndex) => {
      const row = Array.from({length:sorted.length + 1}, () => '');
      row[0] = node.label;
      for(const [column, weights] of sparseRows[rowIndex]) row[column + 1] = weights.join(';');
      rows.push(row);
    });
    return csvWithDocument(rows, selected);
  }
  function isCsvFormat(format: string): boolean {
    return ['matrix-csv','edges-csv','nodes-csv'].includes(format);
  }
  function csvFormatNote(format: string, info: CsvAppendixInfo, edited = false, gridOnly = false): string {
    if(!isCsvFormat(format)) return '';
    // Editing any appendix-bearing export makes it stale: the visible table is
    // what the user just authored, so import it as a plain partial CSV.
    if(edited && info.state !== 'none') return I18N.t('csv_document_edited_note');
    if(info.state === 'complete') return I18N.t('csv_document_note');
    if(info.state === 'partial') return I18N.t('csv_partial_note', {sections: csvSectionLabels(info.names)});
    if(info.state === 'invalid') return csvDamageMessage(info.damage, info.section);
    if(gridOnly) return I18N.t('csv_grid_only_note');
    if(format === 'matrix-csv') return I18N.t('matrix_csv_legacy_note');
    if(format === 'edges-csv') return I18N.t('import_modal_edges_note');
    return I18N.t('import_modal_nodes_note');
  }
  function downloadBlob(name, content, type='application/octet-stream'){
    const blob = new Blob([content], {type}); const url = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    // Fallback: if download didn't work (e.g. sandboxed iframe), offer clipboard copy
    setTimeout(() => {
      toast(I18N.t('download_hint', {name: name}));
    }, 100);
  }
  function showExportPreview(name, content, type, csvBuilder: ((sections: Set<string>) => string) | null = null){
    // Show export content in an editable modal textarea.
    // Dual-purpose: export (edit/copy/download) AND import (paste/edit/import).
    // Detect format from filename extension so the Import button knows how to parse.
    const lowerName = (name || '').toLowerCase();
    let format = 'json';
    if(lowerName.endsWith('.dot') || lowerName.endsWith('.gv')) format = 'dot';
    else if(lowerName.endsWith('.graphml') || lowerName.endsWith('.xml')) format = 'graphml';
    else if(lowerName.includes('edges')) format = 'edges-csv';
    else if(lowerName.includes('matrix')) format = 'matrix-csv';
    else if(lowerName.includes('nodes')) format = 'nodes-csv';
    const hasCsvBuilder = isCsvFormat(format) && !!csvBuilder;
    // A <textarea> normalises CRLF to LF, so compare line endings away —
    // otherwise a perfectly unedited export would look "edited" and lose its
    // lossless appendix.
    const normalizeCsv = (s: string) => s.replace(/^\ufeff/, '').replace(/\r\n?/g, '\n');
    // Granular CSV export options: the visible table is always kept, and each
    // document section can be included or left out. No presets — the default
    // (all checked) is the lossless app copy; unchecking all gives a clean grid.
    const csvOptionsHtml = hasCsvBuilder ? `
        <fieldset id="expCsvContents" style="border:1px solid #334155;border-radius:8px;padding:8px;margin:0;display:flex;flex-direction:column;gap:5px">
          <legend class="tiny muted" style="padding:0 4px">${esc(I18N.t('csv_export_options'))}</legend>
          <label class="row tiny muted" style="gap:6px;margin:0"><input type="checkbox" checked disabled /> ${esc(I18N.t('csv_export_visible_table'))}</label>
          <div style="display:flex;flex-wrap:wrap;gap:4px 12px">
            ${CSV_DOC_SECTIONS.map(section => `<label class="row tiny" style="gap:4px;margin:0"><input type="checkbox" data-csv-section="${section}" checked /> ${esc(I18N.t(CSV_EXPORT_LABEL_KEYS[section]))}</label>`).join('')}
          </div>
          <p class="tiny muted" style="margin:2px 0 0">${esc(I18N.t('csv_export_options_hint'))}</p>
        </fieldset>` : '';
    document.querySelector('.export-modal')?.remove();
    const returnFocus = document.activeElement as HTMLElement;
    const modal = document.createElement('div');
    modal.className = 'export-modal';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-labelledby', 'exportDialogTitle');
    modal.style.cssText = 'position:fixed;inset:0;z-index:100;background:rgba(0,0,0,.72);display:grid;place-items:center;padding:16px';
    modal.innerHTML = `
      <div style="background:#0f172a;border:1px solid #334155;border-radius:14px;padding:14px;max-width:600px;width:100%;max-height:80vh;display:flex;flex-direction:column;gap:8px;box-shadow:0 24px 70px rgba(0,0,0,.55)">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
          <span id="exportDialogTitle" style="font-weight:700;color:#e2e8f0">${esc(name)}</span>
          <div style="display:flex;gap:6px;flex-wrap:wrap">
            <label class="row tiny muted" style="gap:4px;margin:0"><input id="expAppendChk" type="checkbox" /> ${esc(I18N.t('append'))}</label>
            <button class="btn small symbol-only good" id="expImportBtn" title="${esc(I18N.t('import_btn'))}" aria-label="${esc(I18N.t('import_btn'))}"><svg class="ui-icon" aria-hidden="true"><use href="#icon-import"></use></svg></button>
            <button class="btn small symbol-only" id="expCopyBtn" title="${esc(I18N.t('copy'))}" aria-label="${esc(I18N.t('copy'))}"><svg class="ui-icon" aria-hidden="true"><use href="#icon-copy"></use></svg></button>
            <button class="btn small symbol-only" id="expDlBtn" title="${esc(I18N.t('download'))}" aria-label="${esc(I18N.t('download'))}"><svg class="ui-icon" aria-hidden="true"><use href="#icon-export"></use></svg></button>
            <button class="btn small symbol-only danger" id="expCloseBtn" title="${esc(I18N.t('close'))}" aria-label="${esc(I18N.t('close'))}"><svg class="ui-icon" aria-hidden="true"><use href="#icon-close"></use></svg></button>
          </div>
        </div>
        <p class="tiny muted" style="margin:0">${esc(I18N.t('export_modal_desc'))}</p>
        ${isCsvFormat(format) ? `<p class="tiny" id="expFormatNote" role="note" style="margin:0;color:#fbbf24"></p>` : ''}
        ${csvOptionsHtml}
        <textarea aria-label="${esc(name)}" style="flex:1;min-height:clamp(100px,32vh,240px);width:100%;background:#020617;border:1px solid var(--control-border);color:#dbeafe;border-radius:8px;padding:8px;font-family:ui-monospace,monospace;font-size:.6875rem;resize:vertical" spellcheck="false"></textarea>
      </div>`;
    document.body.appendChild(modal);
    const closeModal = () => {
      modal.remove();
      if(returnFocus?.isConnected) returnFocus.focus({preventScroll:true});
    };
    const ta = modal.querySelector<HTMLTextAreaElement>('textarea');
    ta.value = content;
    const noteEl = modal.querySelector<HTMLElement>('#expFormatNote');
    const sectionInputs = hasCsvBuilder ? $$('input[data-csv-section]', modal) : [];
    const selectedSections = () => new Set<string>(sectionInputs.filter(input => input.checked).map(input => input.dataset.csvSection || ''));
    // Is the box still showing the export this preview generated? Regenerating
    // from the checkboxes updates `content`, so a match means "untouched".
    const isOwnExport = (text: string) => hasCsvBuilder && normalizeCsv(text) === normalizeCsv(content);
    // The nonce is what makes "another document" decidable. Every export stamps
    // each of its marker rows with a fresh one; an edit to this preview's own
    // text leaves it untouched, while a file from another document carries a
    // different one. So same nonce = this export, possibly edited (drop the
    // stale appendix); different nonce = a foreign document (keep its appendix).
    const exportNonce = csvAppendixNonce(content);
    const sameLineage = (text: string) => exportNonce !== '' && csvAppendixNonce(text) === exportNonce;
    // The box holds a COMPLETE appendix from ANOTHER document: a file pasted in
    // for the advertised paste fallback. Its appendix is that document, not a
    // stale copy of this one, so it is imported rather than dropped.
    const isForeignComplete = (text: string) =>
      !isOwnExport(text) && !sameLineage(text) && csvAppendixInfo(text).state === 'complete';
    // `rows` is the parse the caller already did, when it has one: the note and
    // the import decision must never disagree about what the file is, and a
    // second parse of the same text is the single most expensive thing here.
    const csvNote = (text: string, rows?: string[][] | null) => csvFormatNote(format,
      csvAppendixInfo(rows || text),
      normalizeCsv(text) !== normalizeCsv(content), hasCsvBuilder && selectedSections().size === 0);
    const refreshNote = (text: string, rows?: string[][] | null) => {
      if(!noteEl) return;
      const note = csvNote(text, rows);
      // A foreign complete CSV keeps its appendix, so the "your edits dropped
      // it" wording would be wrong and the real risk is different: a complete
      // document REPLACES the graph, and its definitions can only be restored
      // when this export carries that section at all.
      const foreign = isForeignComplete(text);
      const missingDefs = foreign && hasCsvBuilder
        && !sectionInputs.some(input => input.checked && input.dataset.csvSection === 'attributes');
      noteEl.textContent = missingDefs
        ? I18N.t('csv_preview_foreign_note') + ' ' + I18N.t('csv_preview_foreign_keys_missing')
        : foreign ? I18N.t('csv_preview_foreign_note') : note;
      noteEl.hidden = !noteEl.textContent;
    };
    refreshNote(content);
    // Pasting a different CSV into the box changes what Import will do; keep
    // the note honest instead of leaving the exporter's wording on screen.
    //
    // This runs on EVERY keystroke of a textarea that can hold tens of
    // megabytes, so it parses at most once per burst and reuses the rows: the
    // note only needs the appendix's shape, and the parse is the expensive part
    // (a 3,000-node grid took a quarter of a second per keystroke). The trailing
    // edge runs after the keystroke has been painted, so typing never waits for
    // it; the Import button always re-reads the text, so a stale note can never
    // change what Import does.
    let noteTimer: any = null;
    const scheduleNote = () => {
      if(noteTimer != null) return;
      const run = () => {
        noteTimer = null;
        refreshNote(ta.value, parseCsv(ta.value));
      };
      if(typeof (window as any).requestIdleCallback === 'function'){
        noteTimer = (window as any).requestIdleCallback(run, {timeout: 200});
      } else {
        noteTimer = setTimeout(run, 150);
      }
    };
    ta.addEventListener('input', () => {
      // An empty / short box is cheap and the note is what tells the user why
      // nothing will import; keep that instant.
      if(ta.value.length <= NOTE_FULL_PARSE_CHARS) refreshNote(ta.value);
      else scheduleNote();
    });
    // Anything the user hands to Copy/Download must mean what it says. An
    // edited export still carried the original appendix, so a later import used
    // the appendix and silently discarded the edit (a label changed on screen
    // came back as the old one). The appendix describes the document as it was
    // exported, so it is dropped from the output as soon as the text diverges
    // from the generated export — exactly what the Import button already did.
    // `content` is the generated export (updated by the checkboxes below), so
    // a mismatch means the user typed something.
    const outputText = () => {
      const text = ta.value;
      // A foreign COMPLETE CSV is the documented paste-and-import fallback: it is
      // another document's file, so its appendix is that document, not a stale
      // copy of this one, and dropping it would discard exactly the fields the
      // user pasted the file for (custom values, settings, title). Only text
      // derived from THIS export can be stale.
      if(!isOwnExport(text) && isForeignComplete(text)) return text;
      if(hasCsvBuilder && normalizeCsv(text) !== normalizeCsv(content)
        && csvAppendixInfo(text).state !== 'none') return stripCsvDocument(text);
      return text;
    };
    // Regenerating from the checkboxes resets the "edited" baseline: the new
    // text IS the export the user chose, not a hand edit of the old one.
    if(csvBuilder){
      for(const input of sectionInputs) input.addEventListener('change', () => {
        content = csvBuilder(selectedSections());
        ta.value = content;
        refreshNote(content);
      });
    }
    // Sync the append checkbox with the global one
    const appendChk = modal.querySelector<HTMLInputElement>('#expAppendChk');
    const globalAppend = $('#optImportAppend');
    if(globalAppend) appendChk.checked = globalAppend.checked;
    appendChk.addEventListener('change', () => { if(globalAppend) globalAppend.checked = appendChk.checked; });
    modal.querySelector('#expImportBtn').addEventListener('click', async () => {
      let text = ta.value;
      if(!text || !text.trim()){ toast(I18N.t('textarea_empty')); return; }
      // An edited file is a hand-authored CSV: drop the appendix so the edits
      // in the visible table actually take effect. A regenerated export has
      // `content` updated above, so its appendix is deliberately kept.
      //
      // A foreign COMPLETE CSV keeps its appendix (see outputText): importing it
      // is the advertised way to load a file whose text was pasted into this box,
      // and it replaces the graph with the document it carries.
      const info = csvAppendixInfo(text);
      if(!isForeignComplete(text) && normalizeCsv(text) !== normalizeCsv(content) && info.state !== 'none') text = stripCsvDocument(text);
      // Pasting a document into the preview is still a full replacement of the
      // user's graph: ask, exactly as the file picker and clipboard paste do.
      if(isCsvFormat(format) && isForeignComplete(text) && (state.nodes.length || state.edges.length)
        && !await uiConfirm(importReplacementMessage(format, matrixImportMode(), info),
          {danger: true, confirmLabel: I18N.t('import_btn')})) return;
      try {
        assertImportTextSize(text, format);
        if(format === 'json') importGraphData(decodeForeignGraphJson(JSON.parse(text)), 'JSON', appendChk.checked);
        else if(format === 'dot') importGraphData(parseDot(text, { units: dotUnitsChoice() }), 'DOT', appendChk.checked);
        else if(format === 'graphml') importGraphData(parseGraphml(text), 'GraphML', appendChk.checked);
        else if(format === 'edges-csv') importEdgesCsv(text, appendChk.checked);
        else if(format === 'matrix-csv') importMatrixCsv(text, appendChk.checked);
        else if(format === 'nodes-csv') importNodesCsv(text, appendChk.checked);
        closeModal();
      } catch(err){ toast(I18N.t('import_failed', {msg: err.message})); }
    });
    modal.querySelector('#expCopyBtn').addEventListener('click', () => {
      const text = outputText();
      copyText(text);
      // Say so, otherwise the clipboard quietly differs from the box on screen
      // and a later import would apply the plain table instead of the appendix.
      if(text !== ta.value) toast(I18N.t('csv_export_stale_dropped'));
    });
    modal.querySelector('#expDlBtn').addEventListener('click', () => {
      const text = outputText();
      downloadBlob(name, text, type);
      if(text !== ta.value) toast(I18N.t('csv_export_stale_dropped'));
    });
    modal.querySelector('#expCloseBtn').addEventListener('click', closeModal);
    modal.addEventListener('click', ev => { if(ev.target === modal) closeModal(); });
    modal.addEventListener('keydown', ev => {
      if(ev.key === 'Escape'){
        ev.preventDefault(); ev.stopPropagation(); closeModal(); return;
      }
      if(ev.key !== 'Tab') return;
      const focusable = $$('button:not(:disabled),input:not(:disabled),textarea:not(:disabled),[tabindex]:not([tabindex="-1"])', modal)
        .filter(isKeyboardVisible);
      if(!focusable.length) return;
      const first = focusable[0], last = focusable[focusable.length - 1];
      if(ev.shiftKey && document.activeElement === first){ ev.preventDefault(); last.focus(); }
      else if(!ev.shiftKey && document.activeElement === last){ ev.preventDefault(); first.focus(); }
    });
    // Focus at the beginning; assigning a long value leaves the caret at the
    // end in some browsers and otherwise opens the preview scrolled to EOF.
    setTimeout(() => {
      ta.focus();
      ta.setSelectionRange(0, 0);
      ta.scrollTop = 0;
      ta.scrollLeft = 0;
    }, 0);
  }
  function fileBase(){ return (state.title || 'graph').replace(/[^a-z0-9_-]+/gi,'-').replace(/^-+|-+$/g,'').slice(0,60) || 'graph'; }
  function exportJson(){ showExportPreview(`${fileBase()}.graph.json`, jsonExportText(), 'application/json;charset=utf-8'); }
  // Map the editor's shape names onto DOT's vocabulary (and back in parseDot).
  //
  // `hexagon` and not `polygon`: GraphViz knows a real `hexagon` shape, and it
  // is the name QVGE stores internally (`CNode.cpp` draws the `hexagon` branch,
  // `fromDotShape` passes it through). Emitting `polygon` + `sides=6` made a
  // round-trip through QVGE turn every hexagon into a disc, because `polygon`
  // matches none of its branches — see QVGE_GAP_ANALYSIS.md §1.8.
  function dotShapeName(shape){
    return shape === 'diamond' ? 'diamond'
      : shape === 'square' ? 'box'
      : shape === 'triangleUp' ? 'triangle'
      : shape === 'triangleDown' ? 'invtriangle'
      : shape === 'hexagon' ? 'hexagon'
      : 'ellipse';
  }
  // DOT does not have one scale — different readers assume different ones, so
  // the exporter states which convention a file follows instead of claiming a
  // universal one (that claim was in an earlier version of this comment and the
  // review was right to reject it):
  //
  //   inches (default) — `pos` in inches with `!`, no `inputscale`. This is what
  //     QVGE's reader assumes (it multiplies by 72 and never reads
  //     `inputscale`) and what its writer emits (`pos/72`, its own
  //     `inputscale` line commented out). It also agrees with `width`/`height`,
  //     which are DOT inches in every format. `neato`/`fdp` read it at 1:1, so
  //     running a layout engine on the file keeps the authored positions.
  //   points — `pos` in points plus `inputscale=72`, for `neato -n`/`-n2`,
  //     which take `pos` as points and ignore `inputscale`.
  //
  // The one combination that is wrong for BOTH is what this shipped before the
  // review: pixel `pos` against inch `width`.
  // QVGE_GAP_ANALYSIS.md §1.7.
  const DOT_UNITS_PER_INCH = 72;
  // A DOT attribute name must be a plain identifier, while a custom id is
  // user-defined and may hold anything, so it is sanitized into one. The prefix
  // is the marker: an attribute starting with it is the editor's, not GraphViz's.
  const GEP_CUSTOM_PREFIX = '_gep_custom_';
  function gepCustomAttr(id){ return GEP_CUSTOM_PREFIX + String(id).replace(/[^A-Za-z0-9_]/g, '_').slice(0, 32); }
  function gepCustomAttrs(custom){
    if(!isRecord(custom)) return [];
    const out = [];
    for(const [cid, value] of Object.entries(custom)){
      if(!cid || value == null) continue;
      out.push(`${gepCustomAttr(cid)}=${dotString(String(value))}`);
    }
    return out;
  }
  type DotExportProfile = 'inches' | 'points';
  function dotExportProfile(): DotExportProfile {
    const el = document.querySelector('#optDotExportUnits') as HTMLSelectElement | null;
    return el?.value === 'points' ? 'points' : 'inches';
  }
  let dotProfile: DotExportProfile = 'inches';
  function dotCoord(value){
    return dotProfile === 'points' ? fmtCoord(value) : fmtCoord(value / DOT_UNITS_PER_INCH);
  }
  // Label typography, mirroring `readDotLabelAttrs` in 46-dot-core.ts: QVGE
  // writes a label's colour/size/font as `fontcolor`/`fontsize`/`fontname`
  // (`CFileSerializerDOT::doWriteLabel`), so a file that only carried `label`
  // reached QVGE with the right text but the wrong typography. Only values the
  // element actually sets are written; an unset colour/size/font stays unset,
  // exactly like every other visual attribute here.
  function dotLabelAttrs(v){
    const out = [];
    if(v.labelColor) out.push(`fontcolor=${dotString(v.labelColor)}`);
    if(v.labelSize != null) out.push(`fontsize=${dotString(v.labelSize)}`);
    // Bold/italic is a suffix on the family in QVGE's format; the editor
    // stores a plain family, so nothing is appended here.
    if(v.labelFont) out.push(`fontname=${dotString(v.labelFont)}`);
    return out;
  }
  function dotId(id){ return /^[A-Za-z_][A-Za-z0-9_]*$/.test(id) ? id : '"' + String(id).replace(/\\/g,'\\\\').replace(/"/g,'\\"') + '"'; }
  // DOT node names are ASCII identifiers in practice: QVGE and older GraphViz
  // builds treat a quoted non-ASCII name as opaque bytes, and a name that is not
  // reproducible across tools is not an identity. So a non-ASCII id is written
  // as a STABLE ASCII alias (`n` + a hash of the id) and the original is kept in
  // `id="..."`, which import prefers — the same trick the edge ids already use.
  // Deterministic, not random: the same document must produce the same DOT.
  function dotAlias(id){
    const s = String(id);
    if(/^[A-Za-z_][A-Za-z0-9_]*$/.test(s)) return s;
    let h = 0x811c9dc5;
    for(let i = 0; i < s.length; i++){ h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    return 'n_' + h.toString(36);
  }
  function dotString(v){ return '"' + String(v ?? '').replace(/\\/g,'\\\\').replace(/"/g,'\\"').replace(/\n/g,'\\n') + '"'; }
  // DOT style mapping for QVGE parity: QVGE uses style values solid/dashed/dotted/dashdot/dashdotdot/none
  // (CUtils::penStyleToText). DOT natively supports solid/dashed/dotted/bold/invis/filled,
  // but QVGE's DOT import (via CUtils) recognises dashdot/dashdotdot as well, so we emit
  // them directly for fidelity; GraphViz will fallback to dashed where unsupported.
  function dotStrokeStyle(style){
    if(!style || style === 'solid') return 'solid';
    if(style === 'dashed') return 'dashed';
    if(style === 'dotted') return 'dotted';
    if(style === 'dashdot') return 'dashdot';
    if(style === 'dashdotdot') return 'dashdotdot';
    if(style === 'none') return 'invis';
    return style;
  }
  // The reader's choice of DOT coordinate units. `auto` trusts the file's own
  // signals (`inputscale`, a layout engine, `bb`); the other two force a
  // convention for files that carry no reliable signal — in particular this
  // app's own exports before the units change, which put raw pixels in `pos`
  // against inch `width`. Units are NOT inferred from the numbers: the review
  // showed any such guess is wrong in both directions.
  function dotUnitsChoice(){
    const el = document.querySelector('#optDotUnits') as HTMLSelectElement | null;
    const v = el?.value;
    return v === 'inches' || v === 'legacyPixels' ? v : 'auto';
  }
  // A matrix cell says "there is a connection with this weight", never which
  // of two readings is meant. `cells` is the historical, literal reading (each
  // populated cell is one edge, so the editor's own undirected edge comes back
  // as two). `mirror` folds a symmetric pair of cells with identical weights
  // into one undirected edge, which is how an undirected graph round-trips.
  // Neither reading can recover the original from the file alone: two directed
  // A→B/B→A edges with the same weights look exactly like one undirected edge.
  // All matrix import paths (file, clipboard, preview textarea) read this one
  // explicit choice; JSON remains the only exact round-trip.
  type MatrixImportMode = 'cells' | 'mirror';
  function matrixImportMode(): MatrixImportMode {
    const el = document.querySelector('#optMatrixImportMode') as HTMLSelectElement | null;
    return el?.value === 'mirror' ? 'mirror' : 'cells';
  }
  function matrixModeLabel(mode: MatrixImportMode): string {
    return I18N.t(mode === 'mirror' ? 'matrix_mode_mirror' : 'matrix_mode_cells');
  }
  function exportDotText(){
    // DOT grammar: the edge operator is fixed by the graph kind — `graph` takes
    // only `--`, `digraph` takes only `->`. Emitting `--` for an undirected edge
    // inside a `digraph` (which a mixed graph needs, for its `dir=both` edge)
    // is a syntax error, so the operator follows the header and the *direction*
    // is carried by `dir` alone: none -> undirected, both -> mutual,
    // forward -> directed.
    const allUndirected = state.edges.length > 0 && state.edges.every(e => edgeIsUndirected(e));
    const header = `${allUndirected ? 'graph' : 'digraph'} ${dotId(fileBase())} {`;
    // `graph` may only use `--`, and a mutual edge is invalid there anyway.
    const op = allUndirected ? '--' : '->';
    // The profile decides both the unit of `pos` and whether the file declares
    // it: inches need no declaration (that is `inputscale`'s default), points
    // must say so or `neato`/`fdp` would divide them by 72 a second time.
    dotProfile = dotExportProfile();
    const graphAttrs = dotProfile === 'points'
      ? 'layout="neato", inputscale="72"'
      : 'layout="neato"';
    const lines = [header, `  graph [${graphAttrs}];`, '  node [style="filled"];'];
    for(const n of state.nodes.toSorted((a,b) => (a.order ?? 0) - (b.order ?? 0))){
      const v = nodeVisual(n);
      const attrs = [`label=${dotString(n.label)}`, `pos=${dotString(`${dotCoord(n.x)},${dotCoord(-n.y)}!`)}`, `shape=${dotString(dotShapeName(v.shape))}`];
      // QVGE DOT: fillcolor=fill, color=stroke.color, penwidth=stroke.size, style=stroke.style
      attrs.push(`fillcolor=${dotString(v.color)}`);
      attrs.push(`color=${dotString(v.strokeColor)}`);
      const ss = v.strokeStyle;
      if(ss === 'none'){
        // QVGE NoPen: penwidth 0 + style invis so QVGE CUtils::textToPenStyle("none")/invis matches
        // GraphViz will not draw border when penwidth 0
        attrs.push(`penwidth=0`);
        attrs.push(`style=${dotString('invis')}`);
      } else {
        attrs.push(`penwidth=${v.strokeSize}`);
        if(ss && ss !== 'solid'){
          attrs.push(`style=${dotString(`filled,${dotStrokeStyle(ss)}`)}`);
        } else if(ss === 'solid'){
          // Explicit solid so round-trip preserves it (GraphViz default is solid anyway)
          attrs.push(`style=${dotString('filled,solid')}`);
        } else {
          attrs.push(`style=${dotString('filled')}`);
        }
      }
      attrs.push(`width=${(v.width/DOT_UNITS_PER_INCH).toFixed(4)}`, `height=${(v.height/DOT_UNITS_PER_INCH).toFixed(4)}`);
      attrs.push(`order=${n.order ?? 0}`);
      // `labelloc`/`labeljust` are real GraphViz attributes but cannot express
      // this editor's five-way position, so it goes under a reserved name too.
      // The RESOLVED position: a node that inherits `top` from its type or the
      // defaults is drawn at `top`, so writing the raw field dropped the property
      // for exactly those nodes and a round-trip returned them to the centre.
      // `v` is nodeVisual's output, the same source as every other attribute here.
      if(v.labelPosition) attrs.push(`_gep_labelPosition=${dotString(v.labelPosition)}`);
      // Only when the node name had to be aliased: the real id must survive, and
      // `id` is already the attribute the edge exporter uses for the same job.
      if(dotAlias(n.id) !== n.id) attrs.push(`id=${dotString(n.id)}`);
      // Read the resolved visual: a type the element does not carry itself is
      // inherited from the defaults and is what the UI shows, so writing the raw
      // field recorded nothing for those nodes.
      if(v.type) attrs.push(`type=${dotString(v.type)}`);
      attrs.push(...dotLabelAttrs(v));
      attrs.push(...gepCustomAttrs(n.custom));
      lines.push(`  ${dotId(dotAlias(n.id))} [${attrs.join(', ')}];`);
    }
    for(const e of state.edges){
      const v = edgeVisual(e);
      const dir = edgeDirection(e);
      const attrs = [`id=${dotString(e.id)}`, `weight=${dotString(e.weight)}`];
      // A real label may legitimately repeat the weight ("3" on a "3" edge), so
      // text alone cannot tell a label from the number the document draws for
      // display. The synthetic one is tagged; `label` without the tag is always
      // a real label, whatever it says.
      if(e.label){
        attrs.push(`label=${dotString(e.label)}`);
      } else if(e.weight && (state.settings.graphDefaults?.edgeWeightMode || 'number') === 'number'){
        attrs.push(`label=${dotString(e.weight)}`);
        attrs.push(`_gepWeightLabel=true`);
      }
      // QVGE: store direction explicitly via dir for DOT
      // QVGE DOT: color, penwidth, style, dir
      attrs.push(`color=${dotString(v.color)}`);
      attrs.push(`penwidth=${v.strokeSize}`);
      if(v.type) attrs.push(`type=${dotString(v.type)}`);
      if(v.labelColor) attrs.push(`fontcolor=${dotString(v.labelColor)}`);
      if(v.labelSize != null) attrs.push(`fontsize=${v.labelSize}`);
      const es = v.strokeStyle;
      if(es) attrs.push(`style=${dotString(dotStrokeStyle(es))}`);
      if(dir === 'mutual') attrs.push(`dir=${dotString('both')}`);
      else if(dir === 'undirected') attrs.push(`dir=${dotString('none')}`);
      else attrs.push(`dir=${dotString('forward')}`);
      if(v.arrowSize != null){
        // `arrowsize` is Graphviz's multiplier, so write it for other tools — but a
        // multiplier is lossy in both directions: 20 -> 1.6667 -> 20.0004, and any
        // value whose multiplier lands under 5 cannot be told apart from an
        // absolute size on the way back in. Our own model stores the absolute
        // size, so carry that exactly as well and let our reader prefer it.
        const mul = v.arrowSize / DEFAULT_ARROW_SIZE;
        const txt = Number(mul.toFixed(4)).toString();
        attrs.push(`arrowsize=${dotString(txt)}`);
        attrs.push(`arrow_size=${dotString(String(v.arrowSize))}`);
      }
      // `type` was the one edge field this exporter never wrote, so a
      // round-trip through DOT silently dropped it while every other edge
      // property survived. QVGE keeps arbitrary edge attributes, so the name
      // is free to use.
      if(v.type) attrs.push(`type=${dotString(v.type)}`);
      attrs.push(...gepCustomAttrs(e.custom));
      attrs.push(...dotLabelAttrs(v));
      // Endpoints are written with the SAME alias the node statements use, or
      // the file would name a node twice: `n_ebrlx5 [id="ключ"]` plus
      // `"ключ" -> "узел"` created a second, empty `ключ` on re-import.
      lines.push(`  ${dotId(dotAlias(e.from))} ${op} ${dotId(dotAlias(e.to))} [${attrs.join(', ')}];`);
    }
    lines.push('}');
    return lines.join('\n') + '\n';
  }
  function exportDot(){ showExportPreview(`${fileBase()}.dot`, exportDotText(), 'text/vnd.graphviz;charset=utf-8'); }
  function xmlEsc(v){ return String(v ?? '').replace(/[&<>'"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&apos;','"':'&quot;'}[c])); }
  // ---- The GraphML field model ------------------------------------------------
  //
  // One table says, for every field this app understands: the attr.name our
  // exporter writes, the alias attr.names other tools use, and how to parse a
  // value. Everything GraphML-related is derived from it — which names are
  // built-in (~so a key is not mistaken for a user definition), which names bind
  // to which field for <data> values and for <default> values, and the parser for
  // each. Adding a field in one place used to mean editing three tables, and they
  // had already drifted: `fillcolor` and `edgecolor` were accepted as <data> but
  // not as <default>, and `labelposition` silently fed neither.
  //
  // `parse` returns undefined for a value it cannot use, leaving the field unset.
  interface GraphmlField {
    /** The property on GraphNode/GraphEdge (or the settings default) this fills. */
    field: string;
    /** attr.name the exporter writes for this field. */
    name: string;
    /** attr.names other tools use for the same field. */
    aliases?: string[];
    /** GraphML attr.type the exporter declares. */
    type?: string;
    /** The exporter's <key> id; defaults to the field name. */
    keyId?: string;
  }
  const num = (raw: unknown, fallback: number, lo: number, hi: number) => clamp(finite(raw, fallback), lo, hi);
  // Pixels -> inches for anything that lands in a Graphviz-named attribute.
  // Graphviz measures in inches (72 per inch), so this is the same conversion the
  // DOT exporter does inline for `width`/`height`. Kept as one function so the
  // two exporters cannot drift apart again.
  // Node size in GraphML is PIXELS, like this editor's own model.
  //
  // I briefly converted it to inches, on the theory that a GraphML reader maps
  // each <data> onto a Graphviz attribute of the same name and Graphviz measures
  // in inches. That was wrong for the reader this format actually targets: QVGE
  // stores the value verbatim and passes it straight to resize()
  // (CFormatGraphML::readNode -> CNode::setAttribute(attr_width)), and its own
  // exporter writes getSize() unconverted. Dividing by 72 shrank a 50px node to
  // 0.69 for every QVGE user. Sizes are written and read as pixels, unchanged.
  //
  // Fractions are kept: a node may legitimately be 50.5 x 45.25, and rounding on
  // the way in silently resized every such node. The clamp stays, since that is
  // the editor's own node range, not a unit conversion.
  const nodeSizeFromGraphml = (raw: string) => clamp(finite(raw, 50), 10, 300);

  const colorOrUndef = (raw: unknown) => parseColor(raw) || undefined;
  const NODE_FIELDS_MODEL: readonly GraphmlField[] = [
    {field: 'label', name: 'label', aliases: ['name']},
    {field: 'id', name: 'id', keyId: 'nodeId'},
    {field: 'order', name: 'order', type: 'int'},
    {field: 'x', name: 'x', aliases: ['posx', 'position.x'], type: 'double'},
    {field: 'y', name: 'y', aliases: ['posy', 'position.y'], type: 'double'},
    {field: 'type', name: 'type'},
    {field: 'shape', name: 'shape', aliases: ['graphics']},
    {field: 'color', name: 'color', aliases: ['fillcolor', 'bgcolor']},
    {field: 'width', name: 'width', type: 'double'},
    {field: 'height', name: 'height', type: 'double'},
    {field: 'strokeColor', name: 'stroke.color', aliases: ['strokecolor']},
    {field: 'strokeSize', name: 'stroke.size', aliases: ['strokesize'], type: 'double'},
    {field: 'strokeStyle', name: 'stroke.style', aliases: ['strokestyle']},
    {field: 'labelColor', name: 'label.color', aliases: ['labelcolor']},
    {field: 'labelFont', name: 'label.font', aliases: ['labelfont']},
    {field: 'labelSize', name: 'label.size', aliases: ['labelsize'], type: 'double'},
    {field: 'labelPosition', name: 'label.position', aliases: ['labelposition']},
  ];
  const EDGE_FIELDS_MODEL: readonly GraphmlField[] = [
    {field: 'weight', name: 'weight', aliases: ['value']},
    {field: 'label', name: 'label', keyId: 'edgeLabel', aliases: ['edgelabel']},
    {field: 'type', name: 'type', keyId: 'edgeType'},
    {field: 'color', name: 'color', keyId: 'edgeColor', aliases: ['edgecolor']},
    {field: 'strokeSize', name: 'stroke.size', keyId: 'edgeStrokeSize', aliases: ['strokesize'], type: 'double'},
    {field: 'strokeStyle', name: 'style', keyId: 'edgeStrokeStyle', aliases: ['stroke.style', 'strokestyle']},
    {field: 'labelColor', name: 'label.color', keyId: 'edgeLabelColor', aliases: ['labelcolor']},
    {field: 'labelFont', name: 'label.font', keyId: 'edgeLabelFont', aliases: ['labelfont']},
    {field: 'labelSize', name: 'label.size', keyId: 'edgeLabelSize', aliases: ['labelsize'], type: 'double'},
    {field: 'directed', name: 'directed', type: 'boolean'},
    {field: 'direction', name: 'direction'},
    {field: 'arrowSize', name: 'arrow.size', keyId: 'arrowSize', aliases: ['arrowsize'], type: 'double'},
  ];
  const GRAPH_FIELDS_MODEL: readonly GraphmlField[] = [
    {field: 'labelsPolicy', name: 'labels.policy'},
    {field: 'edgeWeightMode', name: 'edge.weight.mode'},
    {field: 'edgeWeightMin', name: 'edge.weight.min', type: 'double'},
    {field: 'edgeWeightMax', name: 'edge.weight.max', type: 'double'},
    {field: 'edgeWeightCorr', name: 'edge.weight.corr'},
    {field: 'edgeWidthMin', name: 'edge.width.min', type: 'double'},
    {field: 'edgeWidthMax', name: 'edge.width.max', type: 'double'},
    {field: 'edgeWeightColorLow', name: 'edge.weight.colorLow'},
    {field: 'edgeWeightColorHigh', name: 'edge.weight.colorHigh'},
    {field: 'canvasBgColor', name: 'canvas.bg.color'},
    {field: 'gridMinorColor', name: 'grid.minor.color'},
    {field: 'gridMajorColor', name: 'grid.major.color'},
    {field: 'gridMinorAlpha', name: 'grid.minor.alpha', type: 'double'},
    {field: 'gridMajorAlpha', name: 'grid.major.alpha', type: 'double'},
  ];
  const FIELDS_BY_SCOPE = {graph: GRAPH_FIELDS_MODEL, node: NODE_FIELDS_MODEL, edge: EDGE_FIELDS_MODEL} as const;
  // attr.name (lowercased) -> field, per scope. Every alias resolves here, so a
  // reader never has to know a second spelling.
  const FIELD_BY_NAME: Record<string, Map<string, GraphmlField>> = {};
  for(const [scope, model] of Object.entries(FIELDS_BY_SCOPE)){
    const map = new Map<string, GraphmlField>();
    for(const entry of model){
      for(const name of [entry.name, ...(entry.aliases || [])]) map.set(name.toLowerCase(), entry);
    }
    FIELD_BY_NAME[scope] = map;
  }
  const fieldForName = (scope: string, name: string) => FIELD_BY_NAME[scope]?.get(String(name).toLowerCase());

  // Every <key> the GraphML exporter writes itself, in emission order. Declared
  // once so the custom-definition filter right below can use the same set of
  // reserved ids instead of a hand-copied list that drifts.
  // Derived from the field model above, so the key block and the readers cannot
  // disagree about what a field is called. Order is the model's order: node,
  // edge, graph, which is the order the exporter has always written.
  const GRAPHML_BUILTIN_KEYS: readonly [string, string, string, string][] =
    (['node', 'edge', 'graph'] as const).flatMap(scope =>
      FIELDS_BY_SCOPE[scope].map(entry => [
        entry.keyId || entry.field,
        scope,
        entry.name,
        entry.type || 'string',
      ] as [string, string, string, string]));

  // The one rule core needs: a key is built-in iff it is one of these. Passed as
  // a thunk so classification cannot depend on module evaluation order.
  // The attr.names the importer below reads as built-in, per scope. Kept next to
  // the data map it mirrors so the two cannot drift apart.
  // Every attr.name (canonical and alias) the importer accepts, per scope —
  // derived from the field model, so a name the reader accepts is always a name
  // the classifier recognises as built-in.
  const GRAPHML_READ_NAMES: readonly (readonly [string, string])[] =
    (['node', 'edge', 'graph'] as const).flatMap(scope =>
      [...FIELD_BY_NAME[scope].keys()].map(readName => [readName, scope] as const));

  // Built-in cover = every attr.name our exporter writes for a scope (from
  // GRAPHML_BUILTIN_KEYS, so it cannot drift from the key block) plus the alias
  // names the importer accepts from other tools. Either way the <data> binds to
  // one of our fields, so an unmarked key with that name is not a definition.
  const GRAPHML_BUILTIN_NAMES = new Map<string, string[]>(['graph','node','edge'].map(scope => [scope, []]));
  for(const [, forWhom, attrName] of GRAPHML_BUILTIN_KEYS) GRAPHML_BUILTIN_NAMES.get(forWhom)!.push(String(attrName).toLowerCase());
  registerGraphmlSchema(() => ({readNames: [
    ...GRAPHML_READ_NAMES,
    ...[...GRAPHML_BUILTIN_NAMES].flatMap(([scope, names]) => names.map(readName => [readName, scope] as const)),
  ]}));
  // Provenance, stated rather than inferred.
  //
  // Three rounds of review asked for opposite answers on identical bytes:
  //   * <key id="name" attr.name="name"> in our own export is the user's
  //     definition and must come back;
  //   * <key id="name" attr.name="name"> in a foreign file feeds the node label
  //     and must not appear as a definition;
  //   * <key id="qvge.custom.score"> from a third-party tool is that tool's key,
  //     not ours, so it must not be silently un-prefixed into `score`.
  // Identity cannot decide any of that, so the exporter states it:
  //   - every definition key carries QVGE_CUSTOM_MARKER, and keeps the
  //     definition's own id (no namespacing: an external `qvge.custom.score`
  //     stays distinct from our `score`);
  //   - the document declares a marker on <graphml> so a file is attributable
  //     as a whole, which is what lets older exports (written before markers
  //     existed) still be recognised.
  const GRAPHML_BUILTIN_KEY_IDS = new Set(GRAPHML_BUILTIN_KEYS.map(([keyId]) => keyId));
  const QVGE_NS = 'http://qvge.github.io/graphml';
  const QVGE_CUSTOM_MARKER = 'custom-attribute';
  // Prefix used by the previous export format to namespace definitions. Still
  // read, for documents written by that build.
  const CUSTOM_KEY_PREFIX = 'qvge.custom.';
  // The <key id> each definition is exported under.
  //
  // GraphML ids are document-unique, and a definition may legitimately share a
  // name with a built-in field (`arrowSize`, `weight`). The marker is what says
  // "this is a definition"; the id only has to be unique, so one that would
  // collide with a built-in key takes a numbered suffix, and the definition's
  // own id rides along in qvge:id so it round-trips without drifting.
  //
  // Values are written under the same id, so the <key> lines and the
  // <data key="..."> emitters both read from this one map — re-deriving it in
  // two places is how a de-collided definition silently loses its values to a
  // built-in field on every export.
  type CustomDef = GraphState['customAttributes'][number];
  function customExportKeyIds(): Map<CustomDef, string> {
    const builtinIds = GRAPHML_BUILTIN_KEY_IDS;
    const taken = new Set(builtinIds);
    for(const attribute of state.customAttributes) taken.add(attribute.id);
    const emitted = new Set<string>();
    const map = new Map<CustomDef, string>();
    for(const attribute of state.customAttributes){
      let id = attribute.id;
      if(builtinIds.has(id)){
        // Only the colliding case is rewritten, and deterministically: the first
        // free numbered suffix that no other definition claims.
        for(let suffix = 2; ; suffix++){
          const candidate = `${attribute.id}${suffix}`;
          if(!builtinIds.has(candidate) && !taken.has(candidate) && !emitted.has(candidate)){ id = candidate; break; }
        }
      }
      emitted.add(id);
      map.set(attribute, id);
    }
    return map;
  }
  function graphmlCustomKeyLines(keyIds: Map<CustomDef, string>): string[]{
    return state.customAttributes.map(attribute => {
      const id = keyIds.get(attribute)!;
      const attrName = (attribute as AnyRecord).name || attribute.id;
      // The definition's own id, when the exported key id had to differ. Without
      // it a de-collided `arrowSize` would come back as `arrowSize2` and drift.
      const idAttr = id === attribute.id ? '' : ` qvge:id="${xmlEsc(attribute.id)}"`;
      // The key id this definition was minted from, when it is not the
      // definition's own id (a re-created one). Without it a re-import cannot
      // tell which carried property to rebind and mints afresh — swapping the
      // values of same-named keys on a round-trip. When it equals the
      // definition's own id the default resolution already finds it, so it is
      // omitted to keep ordinary exports byte-stable.
      // Tagged fingerprints (U+0001) are illegal in XML — emit the wire
      // spelling; the parser decodes it straight back onto the stored identity.
      const originAttr = attribute.origin && originForWire(attribute.origin) !== attribute.id ? ` qvge:origin="${xmlEsc(originForWire(attribute.origin))}"` : '';
      return `  <key id="${xmlEsc(id)}" for="${xmlEsc(attribute.scope)}" attr.name="${xmlEsc(attrName)}" attr.type="${xmlEsc(attribute.type)}" qvge:kind="${QVGE_CUSTOM_MARKER}"${idAttr}${originAttr}/>`;
    });
  }
  function exportGraphmlText(){
    const gd = state.settings.graphDefaults;
    const customKeyIds = customExportKeyIds();
    const lines = [`<?xml version="1.0" encoding="UTF-8"?>`, `<graphml xmlns="http://graphml.graphdrawing.org/xmlns" xmlns:qvge="http://qvge.github.io/graphml" qvge:writer="graph-editor-pro" qvge:keys="${GRAPHML_BUILTIN_KEYS.length}">`,
      ...GRAPHML_BUILTIN_KEYS.map(([id, forWhom, attrName, type]) => `  <key id="${id}" for="${forWhom}" attr.name="${attrName}" attr.type="${type}"/>`),
      // Custom definitions come after the built-ins, so a custom id that matches
      // one of them would emit a second <key> with the same id and make every
      // <data key="..."> reference ambiguous. Those keys are emitted under a
      // de-collided id carrying qvge:id back to the definition's own id.
      ...graphmlCustomKeyLines(customKeyIds),
      `  <graph id="${xmlEsc(fileBase())}" edgedefault="directed">`];
    // Graph-level defaults
    lines.push(`    <data key="labelsPolicy">${xmlEsc(gd.labelsPolicy)}</data>`);
    lines.push(`    <data key="edgeWeightMode">${xmlEsc(gd.edgeWeightMode || 'number')}</data>`);
    lines.push(`    <data key="edgeWeightMin">${gd.edgeWeightMin ?? 1}</data>`);
    lines.push(`    <data key="edgeWeightMax">${gd.edgeWeightMax ?? 10}</data>`);
    lines.push(`    <data key="edgeWeightCorr">${xmlEsc(gd.edgeWeightCorr || 'linear')}</data>`);
    lines.push(`    <data key="edgeWidthMin">${gd.edgeWidthMin ?? 1}</data>`);
    lines.push(`    <data key="edgeWidthMax">${gd.edgeWidthMax ?? 8}</data>`);
    lines.push(`    <data key="edgeWeightColorLow">${xmlEsc(gd.edgeWeightColorLow || '#22d3ee')}</data>`);
    lines.push(`    <data key="edgeWeightColorHigh">${xmlEsc(gd.edgeWeightColorHigh || '#f59e0b')}</data>`);
    lines.push(`    <data key="canvasBgColor">${xmlEsc(state.settings.canvasBgColor)}</data>`);
    lines.push(`    <data key="gridMinorColor">${xmlEsc(state.settings.gridMinorColor)}</data>`);
    lines.push(`    <data key="gridMajorColor">${xmlEsc(state.settings.gridMajorColor)}</data>`);
    lines.push(`    <data key="gridMinorAlpha">${xmlEsc(state.settings.gridMinorAlpha)}</data>`);
    lines.push(`    <data key="gridMajorAlpha">${xmlEsc(state.settings.gridMajorAlpha)}</data>`);
    // User-defined custom attribute values (definitions are emitted as <key> above).
    // 'all' definitions apply on every scope and write their values everywhere.
    const customGraphDefs = state.customAttributes.filter(a => defAppliesTo(a, 'graph'));
    const customNodeDefs = state.customAttributes.filter(a => defAppliesTo(a, 'node'));
    const customEdgeDefs = state.customAttributes.filter(a => defAppliesTo(a, 'edge'));
    if(isRecord(state.graphCustom)){
      for(const attr of customGraphDefs){
        if(!Object.prototype.hasOwnProperty.call(state.graphCustom, attr.id)) continue;
        const value = state.graphCustom[attr.id];
        if(value === undefined || value === null) continue; // a stored '' is a stated value
        lines.push(`    <data key="${xmlEsc(customKeyIds.get(attr)!)}">${xmlEsc(formatCustomValue(value))}</data>`);
      }
    }
    // Node defaults are serialised per node below (resolved visuals), so no
    // separate <default> block is emitted.
    // Serialize nodes sorted by order
    const sortedNodes = state.nodes.toSorted((a,b) => (a.order ?? 0) - (b.order ?? 0));
    for(const n of sortedNodes){
      const v = nodeVisual(n);
      const parts = [`    <node id="${xmlEsc(n.id)}">`];
      // QVGE: label is separate data, not the id. Export empty label if none.
      parts.push(`      <data key="label">${xmlEsc(n.label)}</data>`);
      parts.push(`      <data key="nodeId">${xmlEsc(n.id)}</data>`);
      parts.push(`      <data key="order">${xmlEsc(n.order ?? 0)}</data>`);
      parts.push(`      <data key="x">${xmlEsc(fmtCoord(n.x))}</data>`);
      parts.push(`      <data key="y">${xmlEsc(fmtCoord(n.y))}</data>`);
      // The resolved type, like every other visual above: a node whose type is
      // inherited from the document defaults is drawn with that type's style, and
      // writing the raw field omitted it — the round-trip lost the inherited type
      // and the node came back unstyled.
      if(v.type) parts.push(`      <data key="type">${xmlEsc(v.type)}</data>`);
      parts.push(`      <data key="shape">${xmlEsc(v.shape)}</data>`);
      parts.push(`      <data key="color">${xmlEsc(v.color)}</data>`);
      // Pixels, unconverted — see nodeSizeFromGraphml above. (DOT is the format
      // that carries inches; GraphML carries the editor's own units.)
      parts.push(`      <data key="width">${xmlEsc(v.width)}</data>`);
      parts.push(`      <data key="height">${xmlEsc(v.height)}</data>`);
      parts.push(`      <data key="strokeColor">${xmlEsc(v.strokeColor)}</data>`);
      parts.push(`      <data key="strokeSize">${xmlEsc(v.strokeSize)}</data>`);
      parts.push(`      <data key="strokeStyle">${xmlEsc(v.strokeStyle)}</data>`);
      parts.push(`      <data key="labelColor">${xmlEsc(v.labelColor)}</data>`);
      parts.push(`      <data key="labelFont">${xmlEsc(v.labelFont)}</data>`);
      parts.push(`      <data key="labelSize">${xmlEsc(v.labelSize)}</data>`);
      parts.push(`      <data key="labelPosition">${xmlEsc(v.labelPosition)}</data>`);
      if(n.custom){
        for(const attr of customNodeDefs){
          if(!Object.prototype.hasOwnProperty.call(n.custom, attr.id)) continue;
          const value = n.custom[attr.id];
          if(value === undefined || value === null) continue; // a stored '' is a stated value
          parts.push(`      <data key="${xmlEsc(customKeyIds.get(attr)!)}">${xmlEsc(formatCustomValue(value))}</data>`);
        }
      }
      parts.push(`    </node>`);
      lines.push(parts.join('\n'));
    }
    for(const e of state.edges){
      const v = edgeVisual(e);
      const dir = edgeDirection(e);
      const directedBool = dir !== 'undirected';
      const parts = [`    <edge id="${xmlEsc(e.id)}" source="${xmlEsc(e.from)}" target="${xmlEsc(e.to)}" directed="${directedBool ? 'true' : 'false'}">`];
      parts.push(`      <data key="weight">${xmlEsc(e.weight)}</data>`);
      parts.push(`      <data key="edgeLabel">${xmlEsc(e.label)}</data>`);
      if(v.type) parts.push(`      <data key="edgeType">${xmlEsc(v.type)}</data>`);
      parts.push(`      <data key="edgeColor">${xmlEsc(v.color)}</data>`);
      parts.push(`      <data key="edgeStrokeSize">${xmlEsc(v.strokeSize)}</data>`);
      parts.push(`      <data key="edgeStrokeStyle">${xmlEsc(v.strokeStyle)}</data>`);
      parts.push(`      <data key="edgeLabelColor">${xmlEsc(v.labelColor)}</data>`);
      parts.push(`      <data key="edgeLabelFont">${xmlEsc(v.labelFont)}</data>`);
      parts.push(`      <data key="edgeLabelSize">${xmlEsc(v.labelSize)}</data>`);
      parts.push(`      <data key="directed">${directedBool ? 'true' : 'false'}</data>`);
      parts.push(`      <data key="direction">${xmlEsc(dir)}</data>`);
      parts.push(`      <data key="arrowSize">${xmlEsc(v.arrowSize)}</data>`);
      if(e.custom){
        for(const attr of customEdgeDefs){
          if(!Object.prototype.hasOwnProperty.call(e.custom, attr.id)) continue;
          const value = e.custom[attr.id];
          if(value === undefined || value === null) continue; // a stored '' is a stated value
          parts.push(`      <data key="${xmlEsc(customKeyIds.get(attr)!)}">${xmlEsc(formatCustomValue(value))}</data>`);
        }
      }
      parts.push(`    </edge>`);
      lines.push(parts.join('\n'));
    }
    lines.push('  </graph>', '</graphml>');
    return lines.join('\n') + '\n';
  }
  function exportGraphml(){ showExportPreview(`${fileBase()}.graphml`, exportGraphmlText(), 'application/graphml+xml;charset=utf-8'); }
  // JSON may carry U+0001, so tokens travel in the same unambiguous wire
  // spellings as GraphML — one format at every document boundary, and a
  // foreign payload may not mint a token.
  function jsonExportText(){
    // A CLONE of the snapshot: `snapshot()` returns a string, so the parse is
    // already a deep copy — but the loop below rewrites `origin` in place, and a
    // future refactor that passed the live state here would mutate the document
    // on every export (the CSV appendix had exactly that bug in its JSON cells).
    const obj = JSON.parse(snapshot()) as AnyRecord;
    if(isRecord(obj)){
      // `viewBox` is the camera, and the camera is where the user is looking,
      // not where the graph is: zoom out and it grows without limit, pan and it
      // moves. Exporting it as the document's extent made the bounds of a file
      // depend on the last scroll wheel. The file records where the content
      // actually is; the camera stays in snapshots/autosave, where it belongs.
      obj.viewBox = graphBounds();
      if(Array.isArray(obj.customAttributes)){
        for(const attribute of obj.customAttributes as AnyRecord[]){
          if(isRecord(attribute) && typeof attribute.origin === 'string') attribute.origin = originForWire(attribute.origin);
        }
      }
    }
    return JSON.stringify(obj, null, 2);
  }
  // A JSON document boundary is foreign input: wire spellings decode and raw
  // marker-shaped strings may not mint a token. Applied at every place that
  // feeds importGraphData from a JSON.parse — GraphML (already decoded by its
  // parser) and DOT (origins are minted fresh) must never pass through this.
  function decodeForeignGraphJson(data){
    if(!isRecord(data) || !Array.isArray(data.customAttributes)) return data;
    const customAttributes = data.customAttributes.map(attribute =>
      isRecord(attribute) && typeof (attribute as AnyRecord).origin === 'string'
        ? { ...(attribute as AnyRecord), origin: originFromForeign((attribute as AnyRecord).origin) }
        : attribute);
    return { ...data, customAttributes };
  }
  function exportJsonText(){ return jsonExportText(); }
  function replaceWithImportedGraph(data, label='graph'){
    cancelZoomPreview();
    // Preserve current graph defaults (Style tab) when importing — only override
    // if the file explicitly carries its own defaults. The pending new-element
    // custom-value maps are the exception: they are document-local and an
    // import that does not carry its own must not inherit the replaced
    // document's (they would stamp onto elements created later).
    const mergedSettings = {...state.settings, ...(data.settings || {}),
      nodeCustom: isRecord(data.settings) && isRecord((data.settings as AnyRecord).nodeCustom) ? (data.settings as AnyRecord).nodeCustom : Object.create(null),
      edgeCustom: isRecord(data.settings) && isRecord((data.settings as AnyRecord).edgeCustom) ? (data.settings as AnyRecord).edgeCustom : Object.create(null) };
    const sane = sanitizeState({...data, title:data.title || fileBase(), settings: mergedSettings});
    const dropped = takeImportDropped();
    // Snapshot the pre-import document FIRST: after a replace, undo must bring
    // the old document back instead of starting from a one-entry history.
    pushHistory('before import ' + label);
    state = {...state, ...sane, selected:null, selection:{nodes:[], edges:[]}};
    pushHistory('import ' + label);
    syncControls(); updateUndoRedo(); fitView(); queueRender(true, true); saveSoon();
    // The ceilings silently cut the tail of a large document. Saying so matters
    // more than the import message: the graph on screen is no longer the file.
    const lost = dropped.nodes + dropped.edges;
    if(lost > 0){ toast(I18N.t('csv_import_capped', {imported: I18N.t('n_nodes_m_edges', {n: sane.nodes.length, m: sane.edges.length}), dropped: I18N.t('n_nodes_m_edges', {n: dropped.nodes, m: dropped.edges}), limit: I18N.t('n_nodes_m_edges', {n: MAX_IMPORT_NODES, m: MAX_IMPORT_EDGES})})); return; }
    toast(I18N.t('imported', {label: label}));
  }
  // Resolve an element's *unset* visual properties against the defaults of the
  // document it came from.
  //
  // Normally an unset property is resolved at render time by nodeVisual/edgeVisual
  // against state.settings, which is what makes changing a default update every
  // element that inherits it. That works because the element and the defaults live
  // in the same document. Append breaks that: the imported elements join a graph
  // whose settings are deliberately kept, so the imported document's defaults are
  // discarded and its elements would silently inherit the *host* graph's style.
  //
  // Materialising here is the only correct moment — after this the imported
  // document's defaults no longer exist anywhere. Which properties to copy is
  // decided by the fields the element left unset, so nothing is overwritten.
  // Resolve only sanitized source data, exactly as opening the source would.
  // Targets retain traced/remapped custom values; visuals come from the plan's
  // corresponding sanitized entities, never from a second set of validity rules.
  function materializeDefaults(nodes, edges, sourceNodes, sourceEdges, settings){
    for(let i = 0; i < nodes.length; i++){
      Object.assign(nodes[i], nodeVisual(sourceNodes[i], settings));
    }
    for(let i = 0; i < edges.length; i++){
      Object.assign(edges[i], edgeVisual(sourceEdges[i], settings));
    }
  }
  function appendImportedGraph(data, label='graph'){
    // Append mode: merge imported nodes/edges into the current graph.
    // Keep existing settings (styles, defaults, background, grid colors) unchanged.
    // The imported document's own defaults are not kept, so they have to be
    // resolved onto its elements first — otherwise those elements inherit the host
    // graph's style, and an export then writes the wrong values. Read them from
    // the incoming data, before the settings are replaced.
    // Sanitize the source once for identity planning and visual resolution. Keep
    // its own settings here; host settings are applied only by the final pass.
    const plannedTrace = { nodes: [] as number[], edges: [] as number[], complete: true };
    const nodeRoom = Math.max(0, MAX_IMPORT_NODES - state.nodes.length);
    const edgeRoom = Math.max(0, MAX_IMPORT_EDGES - state.edges.length);
    const hostIds = new Set(state.nodes.map(n => n.id));
    // The plan reads the whole payload, with a limit that is a guard against a
    // pathological document rather than a capacity decision.
    //
    // Bounding it by the remaining room looks attractive and is wrong: an id the plan
    // never read is an id nobody can tell apart from a host node of the same name, so
    // an edge naming it silently re-points at the host's node. That is a correctness
    // property, not a performance one, and it must not be traded for speed. The cost
    // of reading everything is addressed in the sanitizer instead: it processes entries
    // linearly, and malformed ones are no longer charged to the limit.
    const PLANNING_LIMIT = 200000;
    const planned = sanitizeState(data, {
      externalNodeIds: hostIds, recordDropped: false,
      limits: {nodes: PLANNING_LIMIT, edges: PLANNING_LIMIT},
      // The plan remembers which payload entry produced each survivor, so the
      // authoritative pass can reuse those entries instead of matching text.
      trace: plannedTrace
    });
    // A payload larger than the planning window is REFUSED, not partly planned.
    //
    // Past the window the plan has not seen every id, and an id it has not seen is
    // indistinguishable from a host node of the same name: with 200,000 valid nodes
    // ahead of one named `outside`, an edge meant for that node re-pointed at the
    // host's `outside` and nothing reported it. There is no bound that makes a
    // partial plan safe — the ambiguity is exactly what the plan exists to resolve —
    // so the honest answer is to decline the document. The window is 200,000
    // entries, far above the 3,000/8,000 an append can actually keep; reaching it
    // means the file is unusable as an append regardless of how its edges resolve.
    if(plannedTrace.complete === false){
      toast(I18N.t('import_failed', {msg: I18N.t('err_import_too_many_entries', {limit: PLANNING_LIMIT})}));
      return;
    }
    // Entries the sanitizer rejected outright (an invalid record, or an edge to a
    // node that exists in neither document) never reach the capacity question, so
    // they do not spend a slot and are not counted as capacity losses — the payload
    // could not express them, which is not the destination's ceiling to report.
    // Phase 2 — spend capacity, in the payload's own order, on entries that are
    // valid. Invalid entries no longer consume a slot, and the count below is of
    // genuinely dropped valid entries.
    const keptPlannedNodes = planned.nodes.slice(0, nodeRoom);
    // The payload index of each survivor, from the plan's own trace. Positions are
    // kept alongside the entries rather than recomputed later: every attempt to
    // re-derive them by comparing ids or endpoint text eventually met a payload where
    // those strings no longer agreed with the entries they described.
    const keptNodeSources = plannedTrace.nodes.slice(0, nodeRoom);
    const keptPlannedNodeIds = new Set(keptPlannedNodes.map(node => node.id));
    // Every id the payload itself defines, whether or not it fits. This is what makes
    // an ambiguous name resolvable: `dropped` means the payload's node even when the
    // cap rejected that node, so an edge to it is dropped rather than silently
    // re-pointed at a host node that happens to share the name. Without this, the
    // two ids are one string and nothing downstream can tell them apart.
    const payloadPlannedIds = new Set(planned.nodes.map(node => node.id));
    // An edge survives only if BOTH endpoints exist after the cap: a node that fits,
    // or one the host already has — never a payload node that did not fit.
    const endpointSurvives = (id) => {
      if(keptPlannedNodeIds.has(id)) return true;
      if(payloadPlannedIds.has(id)) return false;   // the payload's own node, dropped
      return hostIds.has(id);                        // a node the host already has
    };
    // The surviving edges and their payload indexes, kept in step.
    const survivingPlannedEdges = [];
    const survivingEdgeSources = [];
    for(let i = 0; i < planned.edges.length; i++){
      const edge = planned.edges[i];
      if(!endpointSurvives(edge.from) || !endpointSurvives(edge.to)) continue;
      survivingPlannedEdges.push(edge);
      survivingEdgeSources.push(plannedTrace.edges[i]);
    }
    const keptPlannedEdges = survivingPlannedEdges.slice(0, edgeRoom);
    const keptEdgeSources = survivingEdgeSources.slice(0, edgeRoom);
    const droppedByCap = {
      nodes: Math.max(0, planned.nodes.length - keptPlannedNodes.length),
      edges: Math.max(0, planned.edges.length - keptPlannedEdges.length)
    };
    // Phase 3 — definitions the kept elements need get first claim on the remaining
    // budget. A definition is needed when a KEPT element's values name it; an edge
    // that the capacity dropped cannot spend a slot a kept edge needs.
    // A value key names a definition of a specific SCOPE. The same id may be declared
    // for nodes and for edges, and those are different properties — so the priority
    // set is keyed by scope and id together. Without the scope, an unused edge
    // definition called `score` outranked the node definition a retained node's value
    // actually needed: the edge definition took the last slot, and the node's value
    // survived only as an orphan bound to a definition that does not apply to it.
    const neededDefs = new Set<string>();
    const defKey = (scope, id) => scope + '\u0000' + id;
    const noteValueKeys = (custom, scope) => {
      if(!isRecord(custom)) return;
      for(const key of Object.keys(custom)){
        // A value key is a definition id verbatim. Splitting on `|` looked
        // reasonable when keys were assumed to carry a scope prefix, but a pipe is
        // an ordinary character in a property id: a definition called `region|A` was
        // read as `A`, so the value looked unreferenced and its definition lost the
        // slot to an unused one.
        neededDefs.add(defKey(scope, String(key)));
      }
    };
    // Read from the PAYLOAD entries, not the plan's. The sanitizer truncates a custom
    // key to the 128-character storage cap, so two long ids that share their first
    // 128 characters are one key in the plan — and the retained node's value would be
    // attributed to the definition of whichever node was dropped. The payload holds
    // both keys at full length, which is the form the definitions are declared under.
    const payloadNodes = Array.isArray(data?.nodes) ? data.nodes : [];
    const payloadEdges = Array.isArray(data?.edges) ? data.edges : [];
    for(const index of keptNodeSources) if(isRecord(payloadNodes[index])) noteValueKeys(payloadNodes[index].custom, 'node');
    for(const index of keptEdgeSources) if(isRecord(payloadEdges[index])) noteValueKeys(payloadEdges[index].custom, 'edge');
    noteValueKeys(data?.graphCustom, 'graph');
    const isNeeded = (def) => {
      if(!isRecord(def)) return false;
      const id = String(def.id ?? '').trim();
      if(!id) return false;
      // Scope decides. A definition is needed by a value of its own scope, and an
      // 'all' definition is needed by a value of any scope.
      //
      // The fallback is one-directional on purpose. Adding `all|id` for every value
      // made every definition of that id match — which is how an unused edge
      // definition still won the last slot — because `all|id` was true for a node
      // value as well. Only the definition's own scope decides, plus 'all' covering
      // the narrower ones.
      const scope = ['graph','node','edge','all'].includes(String(def.scope)) ? String(def.scope) : 'node';
      if(scope === 'all') return [...neededDefs].some(key => key.endsWith('\u0000' + id));
      return neededDefs.has(defKey(scope, id));
    };
    const carriedDefs = Array.isArray(data?.customAttributes) ? data.customAttributes : [];
    // Ordered, never filtered: unneeded definitions move to the back but still go
    // through the capper, so one that does not fit is still counted and reported.
    // Order is otherwise untouched — the capper mints a colliding id in declaration
    // order.
    const orderedDefs = [
      ...carriedDefs.filter(def => isNeeded(def)),
      ...carriedDefs.filter(def => !isNeeded(def))
    ];
    const { defs: cappedDefs, skipped: defsSkipped, renameByPair, renamed } = capCustomDefinitions(orderedDefs, state.customAttributes);
    if(defsSkipped) toast(I18N.t('attribute_import_skipped', { n: defsSkipped }));
    if(renamed) toast(I18N.t('attribute_scope_renamed', { n: renamed }));
    // Definitions re-created under a fresh id (or reused across an earlier mint)
    // bind their payload's values to the RESOLVED id. Done in phase 4, immediately
    // before the traced entries are read, so nothing re-reads the unremapped payload.
    const mergedCustomAttributes = [...state.customAttributes, ...cappedDefs];
    // Phase 4 — take each survivor's content from the payload entry the plan traced it
    // to.
    //
    // The plan resolves IDENTITY (which node an edge really reaches, what id a node
    // really gets); the payload supplies CONTENT (labels, weights, values, styling).
    // The plan's own content is not usable: it was read against the payload's uncapped
    // definitions, where two keys that truncate to the same 128-character id collapse
    // and one value is lost.
    //
    // The link is the trace, not a comparison. Matching sanitized edges back to raw
    // ones by id and endpoint text failed in three different ways: an endpoint
    // normalised from `a!` to `a` no longer matched; two parallel edges with the same
    // endpoints matched each other; and an omitted id colliding with an explicit `e1`
    // matched the wrong entry — each time silently, and each time giving an edge
    // another edge's label, weight, direction, type, colour and values.
    data = remapImportedCustomValues(data, renameByPair);
    // Graph-scope values are remapped with the same call, so the merged map must be
    // read AFTER it. Building it from the un-remapped payload left every graph value
    // keyed by the id its own file used, which the final read then resolved against
    // the RENAMED definitions — the value landed on whichever definition now held that
    // spelling, or on nothing at all.
    const mergedGraphCustom = { ...(isRecord(state.graphCustom) ? state.graphCustom : {}), ...(isRecord(data.graphCustom) ? data.graphCustom : {}) };
    const remappedNodes = Array.isArray(data?.nodes) ? data.nodes : [];
    const remappedEdges = Array.isArray(data?.edges) ? data.edges : [];
    const keptNodesSource = keptPlannedNodes.map((plannedNode, k) => {
      const raw = remappedNodes[keptNodeSources[k]];
      return { ...(isRecord(raw) ? raw : {}), id: plannedNode.id };
    });
    // Endpoints come from the plan; traced payload entries retain remapped custom
    // values. Sanitized source visuals are applied below.
    const keptEdgesSource = keptPlannedEdges.map((plannedEdge, k) => {
      const raw = remappedEdges[keptEdgeSources[k]];
      return { ...(isRecord(raw) ? raw : {}), id: plannedEdge.id, from: plannedEdge.from, to: plannedEdge.to };
    });
    // Resolve the visual the source document drew, using the defaults THAT document
    // was opened with. `data.settings` is only what the file spelled out; a payload
    // that omits them entirely is still opened against the built-in defaults, so
    // passing the raw object resolved against nothing and the elements arrived at
    // the host's styling.
    materializeDefaults(keptNodesSource, keptEdgesSource, keptPlannedNodes, keptPlannedEdges, planned.settings);
    const sane = sanitizeState({...data, nodes: keptNodesSource, edges: keptEdgesSource, settings: state.settings, customAttributes: mergedCustomAttributes, graphCustom: mergedGraphCustom}, {externalNodeIds: hostIds});
    // Map imported node IDs to avoid collisions with existing nodes
    const existingIds = new Set(state.nodes.map(n => n.id));
    const idMap = new Map();
    let counter = state.nextNode;
    for(const n of sane.nodes){
      let newId = n.id;
      if(existingIds.has(newId)){
        // Bounded allocation: an unsafe or exhausted counter cannot be
        // incremented in a loop, so fall back to a fresh safe id instead.
        const allocated = allocateLocalId('n', existingIds, counter);
        newId = allocated.id;
        counter = allocated.next;
      } else {
        counter = advanceCounterFromId(counter, newId);
      }
      existingIds.add(newId);
      idMap.set(n.id, newId);
      n.id = newId;
      // Offset position to avoid overlap with existing nodes
      n.x += 200; n.y += 200;
    }
    // Give the appended nodes consecutive places at the end of the display order.
    //
    // `order` is a sequence the user reorders (matrix move buttons, Sort by label,
    // Renumber), not a free-form field, and existing nodes hold 0..N-1. Appending
    // used to compute `state.nodes.length + count(host order >= this order)` inside
    // the loop above — but nothing is pushed to state.nodes until after it, so the
    // count was re-read against an unchanged array and the incoming document's own
    // 0,1,2... offsets leaked through: a 3-node host took 3 and 4 as 6 and 5, and
    // an empty host gave every node 0. Position-in-the-list is the order that
    // append should keep; the incoming numbers only decide it when the document
    // defines an order of its own.
    const incomingOrder = new Map(sane.nodes.map(node => [node.id, node.order]));
    sane.nodes.sort((a, b) => (incomingOrder.get(a.id) ?? 0) - (incomingOrder.get(b.id) ?? 0));
    // Continue from the highest order actually in the document, not from the node
    // count. Orders are not guaranteed consecutive — a document loaded from a file,
    // or one the user has reordered, can hold 100 and 200 with two nodes — so
    // `state.nodes.length` gave an appended node order 2, which sorted it to the
    // top of the list and made it the first row of the matrix.
    let nextOrder = state.nodes.reduce((max, node) => Math.max(max, (node.order ?? 0) + 1), 0);
    sane.nodes.forEach(node => { node.order = nextOrder++; });
    // Remap edge endpoints — DISCARD edges with dangling references.
    // An edge is dangling if its endpoint wasn't in the imported nodes list
    // AND doesn't already exist in the current graph (would "snap" to wrong node).
    const existingEdgeIds = new Set(state.edges.map(e => e.id));
    const validEdges = [];
    let discarded = 0;
    let edgeCounter = state.nextEdge;
    for(const e of sane.edges){
      // Resolve endpoints: prefer idMap (imported node), else check if it's an existing node
      const newFrom = idMap.has(e.from) ? idMap.get(e.from) : (existingIds.has(e.from) ? e.from : null);
      const newTo = idMap.has(e.to) ? idMap.get(e.to) : (existingIds.has(e.to) ? e.to : null);
      if(newFrom == null || newTo == null){
        // Edge references a node that doesn't exist in import or current graph — discard
        discarded++;
        continue;
      }
      e.from = newFrom;
      e.to = newTo;
      let newId = e.id;
      if(existingEdgeIds.has(newId)){
        const allocated = allocateLocalId('e', existingEdgeIds, edgeCounter);
        newId = allocated.id;
        edgeCounter = allocated.next;
      } else {
        edgeCounter = advanceCounterFromId(edgeCounter, newId);
      }
      existingEdgeIds.add(newId);
      e.id = newId;
      validEdges.push(e);
    }
    // The document must stay inside the same ceiling the loader applies, or the
    // appended entries are written to autosave and then silently dropped on the
    // next reload: the toast says "appended", the user keeps the node until they
    // reopen the app, and then it is gone. The ceiling is a property of the whole
    // document, so append has to account for what the host already holds.
    // The node ceiling was applied before anything was resolved, so `sane.nodes`
    // is already what fits. Edges still have a ceiling of their own to meet; their
    // endpoints are resolved now, and `sanitizeState` dropped any that referenced a
    // node which did not survive — which is why no dangling edge can remain here.
    const keptNodes = sane.nodes;
    const keptEdges = validEdges.slice(0, edgeRoom);
    state.nodes.push(...keptNodes);
    state.edges.push(...keptEdges);
    // sanitizeState(merged) is the authoritative definition list: current
    // definitions first (they win on same-id-and-scope conflicts), imported
    // definitions after, with scope-aware renames already applied and values
    // rebound. Assign it wholesale — pushing only the non-cross-scope
    // remainder would keep a pre-rename straggler in the document.
    state.customAttributes = sane.customAttributes;
    if(isRecord(sane.graphCustom)) state.graphCustom = sane.graphCustom;
    state.nextNode = Math.max(state.nextNode, counter);
    state.nextEdge = Math.max(state.nextEdge, edgeCounter);
    // The append path keeps the current settings, but may contribute new
    // definitions — repaint every custom-property surface so the Data tab,
    // the pending-defaults editors and the selection panel show them.
    flushDeferredCustomAttributes(); syncEditTypeLists(); renderSelectionPanel();
    pushHistory(`append ${label}`);
    queueRender(true, true); saveSoon();
    const capped = takeImportDropped();
    // Entries cut by the *document* ceiling, on top of whatever the payload itself
    // lost while it was sanitised.
    // What the payload itself could not express (invalid entries) plus what did not
    // fit. Invalid entries are the payload's problem and stay silent; capacity is
    // the destination's, and is reported.
    capped.nodes += droppedByCap.nodes;
    capped.edges += droppedByCap.edges;
    capped.edges += validEdges.length - keptEdges.length;
    const lost = capped.nodes + capped.edges;
    // Truncation first: it means the document itself did not fit, so the counts
    // below would understate what the user expected to see.
    if(lost > 0){
      toast(I18N.t('csv_import_capped', {imported: I18N.t('n_nodes_m_edges', {n: keptNodes.length, m: keptEdges.length}), dropped: I18N.t('n_nodes_m_edges', {n: capped.nodes, m: capped.edges}), limit: I18N.t('n_nodes_m_edges', {n: MAX_IMPORT_NODES, m: MAX_IMPORT_EDGES})}));
      return;
    }
    toast(discarded > 0
      ? I18N.t('appended_n_m_discarded', {label, n: keptNodes.length, m: keptEdges.length, d: discarded})
      : I18N.t('appended_n_m', {label, n: keptNodes.length, m: keptEdges.length}));
  }
  // Identity of an imported definition against the current document (and the
  // payload itself), in one pass over the carried list:
  //   1) exact id AND scope match — the current definition wins, the carried
  //      one merges for free (committed contract).
  //   2) provenance reuse — the same property (same recorded attr.name, same
  //      scope) already lives under another id minted by an earlier import.
  //      Rebind the carried values to it. A candidate whose id is a key of
  //      the incoming file is never reused: that key may well be a different
  //      property. Reuse requires both sides to record the same name — an
  //      unnamed definition is never claimed for a foreign property.
  //   3) otherwise the id is free — no existing definition claims it.
  //   4) the id is taken in another scope (or pair) — mint a fresh id, record
  //      the carried id as provenance so the NEXT import resolves here, and
  //      rebind the carried values.
  // Definitions beyond the capacity cap are skipped with a toast. Returns
  // { defs, skipped, renameByPair, renamed }; renameByPair maps
  // 'scope|carriedId' -> resolved id for reused/minted definitions, so the
  // caller remaps the carried payload's values to the resolved id.
  // Remaps the custom-value keys of an IMPORTED payload whose definitions
  // were re-created or reused by capCustomDefinitions: every
  // 'scope|carriedId' entry moves the carried values onto the resolved id.
  // Restricted to the payload — the current document's own values keep their
  // keys. Also remaps new-element defaults carried in the payload's settings,
  // which the replace path merges (append ignores them entirely).
  function remapImportedCustomValues(data, renameByPair){
    if(!renameByPair || !renameByPair.size || !isRecord(data)) return data;
    const remapCustom = (map, scope) => {
      if(!isRecord(map)) return map;
      const out = Object.create(null);
      for(const key of Object.keys(map)){
        // A carried definition may resolve under its own scope or as 'all' —
        // check both, the exact scope first.
        out[renameByPair.get(scope + '|' + key) || renameByPair.get('all|' + key) || key] = map[key];
      }
      return out;
    };
    const remapEntity = (entity, scope) =>
      isRecord(entity) && isRecord(entity.custom) ? { ...entity, custom: remapCustom(entity.custom, scope) } : entity;
    const settings = isRecord(data.settings) ? (() => {
      const s = { ...data.settings };
      if(isRecord(s.nodeCustom)) s.nodeCustom = remapCustom(s.nodeCustom, 'node');
      if(isRecord(s.edgeCustom)) s.edgeCustom = remapCustom(s.edgeCustom, 'edge');
      return s;
    })() : data.settings;
    return { ...data,
      graphCustom: remapCustom(data.graphCustom, 'graph'),
      nodes: (Array.isArray(data.nodes) ? data.nodes : []).map(node => remapEntity(node, 'node')),
      edges: (Array.isArray(data.edges) ? data.edges : []).map(edge => remapEntity(edge, 'edge')),
      settings,
    };
  }
  function capCustomDefinitions(defs, existingDefs){
    const existing = Array.isArray(existingDefs) ? existingDefs : [];
    let budget = Math.max(0, CUSTOM_DEFINITIONS_MAX - existing.length);
    const scopeOf = (a: AnyRecord | null | undefined) => ['graph','node','edge','all'].includes(String(a?.scope)) ? String(a?.scope) : 'node';
    // Provenance agreement for the reuse scan. The recorded attr.name is the
    // property's identity across imports; a missing name on either side means
    // the property cannot be proven different, so it may reuse.
    const provMatch = (ex: AnyRecord | undefined, inc: AnyRecord | undefined) => {
      const en = String(ex?.name ?? '').trim().toLowerCase(), inm = String(inc?.name ?? '').trim().toLowerCase();
      // Reuse only on positive evidence — the same property name recorded on
      // both sides. An unnamed definition is claimed by whoever created it;
      // an incoming property may never guess at it.
      return en !== '' && en === inm;
    };
    // Every id the incoming payload itself uses — a mint may never hand one
    // out to another definition, or a freshly minted id collides with a later
    // incoming definition that was meant to keep it. Reuse candidates whose id
    // is one of those keys are likewise never reused.
    const fileKeys = new Set<string>();
    for(const raw of Array.isArray(defs) ? defs : []){
      if(!isRecord(raw)) continue;
      const carriedId = String(raw.id ?? '').trim().slice(0, 128);
      if(carriedId) fileKeys.add(carriedId);
    }
    const byPair = new Map<string, AnyRecord>();
    const byId = new Set<string>();
    for(const a of existing){ byPair.set(String(a?.id) + '|' + scopeOf(a), a); byId.add(String(a?.id)); }
    // A definition can be claimed at most once per import. Without this, two
    // incoming properties that merely share a recorded name would both reuse
    // the first match — remapping both value maps onto one definition and
    // overwriting one's values with the other's. Claims are tracked by
    // id|scope; the same pair of pools covers the document's definitions and
    // the ones kept earlier in this pass.
    const claimed = new Set<string>();
    const pairOf2 = (id: unknown, scope: unknown) => String(id ?? '') + '|' + String(scope ?? '');
    // Reuse is resolved before capacity accounting — a reuse mints nothing and
    // must never be blocked by a full document.
    const kept = [];
    const renameByPair = new Map<string, string>();
    let skipped = 0, renamed = 0;
    for(const raw of Array.isArray(defs) ? defs : []){
      if(!isRecord(raw)) continue; // unparseable: sanitize drops it too
      // The payload's value keys spell the id the way the payload wrote it,
      // not the truncated storage form — keep that spelling. Truncating
      // first and then keying the value remap by the truncated id made two
      // keys sharing their first 128 characters collide onto one entry, and
      // every value bound to the surviving definition went to whichever was
      // remapped last.
      const origId = String(raw.id ?? '');
      const fullId = origId.trim();
      const id = fullId.slice(0, 128);
      if(!id) continue; // no id: sanitize drops it too
      const scope = scopeOf(raw);
      const pairKey = id + '|' + scope;
      let inc: AnyRecord = {...raw, id, scope};
      // 1) Exact id AND scope — the current definition wins when the two
      // definitions cannot be proven different (either side without a recorded
      // name, or matching names): the carried one merges for free. A recorded
      // and DIFFERENT name means a different property sharing the id, so it
      // falls through to minting instead of stranding its values. An 'all'
      // definition is the document's definition for this id on every scope,
      // so it covers a narrower incoming pair the same way.
      const pairHit = byPair.get(pairKey) ?? (scope !== 'all' ? byPair.get(id + '|all') : undefined);
      if(pairHit){
        const pn = String(pairHit?.name ?? '').trim().toLowerCase(), inn = String(inc.name ?? '').trim().toLowerCase();
        const namesMerge = !pn || !inn || pn === inn;
        // Identity across imports is the recorded origin (a re-exported
        // payload keeps the key id its definition was minted from; an older
        // payload defaults it to the carried id) — the exact-pair branch is
        // the same identity question for the exact id. Both sides recording
        // conflicting origins proves a different property sharing the id, so
        // it falls through to minting; a definition without a recorded
        // origin keeps the committed contract and merges for free.
        // An origin-less existing definition is no license to merge a
        // longer incoming key onto it: the only evidence it offers is its
        // own id, so a key differing only past the storage cap proves
        // nothing was ever shared — it mints. Only an exactly-equal,
        // never-truncated key id (or a recorded origin match) keeps the
        // free merge. Without this, two keys sharing the 128-char prefix of
        // an unproven definition both bound to it and overwrote each other.
        const pairOrigin = String((pairHit as AnyRecord)?.origin ?? '').trim() || String(pairHit?.id ?? '').trim();
        const incOriginPair = String((inc as AnyRecord)?.origin ?? '').trim() || literalForeignIdentity(fullId);
        const originsMerge = pairOrigin === incOriginPair;
        if(namesMerge && originsMerge){ // merges without capacity
          renameByPair.set(scope + '|' + origId, String(pairHit.id));
          continue;
        }
      }
      // 2) Provenance reuse — the property already lives under another id.
      // Identity outranks name: a definition created by an earlier import
      // records the carried key id it was minted from (`origin`), and a
      // candidate with the same origin is bound regardless of declaration
      // order — GraphML key ids distinguish properties even when their
      // recorded names match. Two guards keep identity from claiming a
      // DIFFERENT property that merely shares the key id: the recorded
      // names, when both sides carry one, must agree; and the candidate's
      // origin must be the incoming definition's origin (a definition the
      // payload re-exports keeps it, an older document defaults it to its
      // own id). Failing an identity match, the legacy attr.name rule
      // applies as it always has and binds only definitions with NO
      // recorded origin — a provenance-tracked definition was created for a
      // specific key id and may not drift onto a different one. A
      // definition claimed by an earlier property in this file is likewise
      // no longer a candidate.
      const incOrigin = String(inc.origin ?? '').trim() || literalForeignIdentity(fullId);
      const incNameLc = String(inc.name ?? '').trim().toLowerCase();
      const nameAgreement = (e: AnyRecord | undefined) => {
        const en = String(e?.name ?? '').trim().toLowerCase();
        return !en || !incNameLc || en === incNameLc;
      };
      const covers = (e: AnyRecord | undefined) => { const s2 = scopeOf(e); return s2 === scope || s2 === 'all'; };
      const identity = [...existing, ...kept].find(e => e && covers(e)
        && !claimed.has(pairOf2(e?.id, scopeOf(e)))
        && !fileKeys.has(String(e?.id))
        && e?.origin && String(e.origin) === incOrigin
        && nameAgreement(e));
      if(identity){
        renameByPair.set(scope + '|' + origId, String(identity.id));
        claimed.add(pairOf2(identity.id, scopeOf(identity)));
        continue; // free reuse
      }
      if(inc.name){
        const reused = [...existing, ...kept].find(e => e && covers(e)
          && !claimed.has(pairOf2(e?.id, scopeOf(e)))
          && !fileKeys.has(String(e?.id))
          && (!e?.origin || String(e.origin) === incOrigin)
          && provMatch(e, inc));
        if(reused){
          renameByPair.set(scope + '|' + origId, String(reused.id));
          claimed.add(pairOf2(reused.id, scopeOf(reused)));
          continue; // free reuse
        }
      }
      // 3)/4) New definition, under the cap.
      if(budget <= 0){ skipped++; continue; }
      budget--;
      let finalId = id;
      if(byId.has(id) || pairHit){
        // The id is taken — in another scope, by a different property with the
        // same id and scope, or in the incoming payload. The carried definition
        // needs its own. The mint may not hand out any id used anywhere in the
        // incoming payload (not just the ones processed so far).
        const taken = new Set(byId);
        for(const a of kept) taken.add(String(a?.id));
        for(const carried of fileKeys) taken.add(carried);
        finalId = uniqueCustomAttributeId(id, taken);
        renameByPair.set(scope + '|' + origId, finalId);
        // Record the carried id as the name when there is none — it is the
        // property's identity across imports, and without it the next import
        // of the same file cannot find this definition and mints another.
        if(!inc.name) inc = { ...inc, name: id };
        renamed++;
        byId.add(finalId);
      } else {
        byId.add(id);
        if(origId !== id) renameByPair.set(scope + '|' + origId, id);
      }
      const def = finalId === id ? inc : {...inc, id: finalId};
      // Record the carried key id this definition was minted from — the
      // identity a re-import matches against. A payload that re-exports an
      // earlier definition keeps the origin it was minted from; a fresh
      // mint defaults it to the carried id. The recorded name stays the
      // attr.name for export spelling.
      // Origins reaching this function are already internal identities:
      // every file parser decodes its own wire spellings at the boundary
      // (JSON at the parse sites, GraphML in the parser, clipboard on
      // paste), and values are internal by the time any in-app code mints
      // them. Re-decoding here would re-tag a real token as a fresh one —
      // identity must be stable across one import, one export, forever.
      // A bare key id is not an identity claim either — it mints the
      // literal fingerprint exactly once, at this fallback.
      // The identity is re-encoded on the way out, not stored verbatim: it came
      // from a file, so it is a literal (a token must round-trip through the wire
      // spelling, which originForWire/originFromForeign handle for every other
      // import). Writing the raw string instead minted a definition whose origin
      // could not be decoded again, so the next import of the same file failed to
      // recognise it and bound the property to the wrong definition.
      // Record an identity only when the stored id cannot say it by itself: a
      // carried origin (re-exported, re-encoded for the wire), a key longer than
      // the storage bound (its fingerprint is the only thing that tells it apart
      // from another key sharing its first 128 characters) or a renamed id. A
      // plain short key needs nothing — minting `origin: 'priority'` for it made a
      // CSV/JSON round-trip change the document, because every definition came
      // back carrying an identity its original never had.
      // "The whole key survives in the id" is what decides it: a key longer than
      // the 128-character storage bound is indistinguishable from another key
      // sharing that prefix, so its fingerprint is the identity. A key that fits
      // needs no identity of its own — the id is it.
      //
      // Identities reaching this function are INTERNAL (the file parsers already
      // decoded their wire spellings at the boundary), so they are stored as they
      // are. Re-encoding here with originForWire escaped a real token (`h106:…`)
      // into a literal (`l106:h106…`), so the next import could no longer match
      // it and the property lost its identity on the second round trip.
      //
      // A definition that keeps the id it already had needs no recorded origin;
      // one that is NEW here, or whose key does not survive in its id, records the
      // carried key so the next import of the same file resolves to it again.
      // Record the carried key only when the stored id does NOT spell it back.
      // That covers the three cases where the id alone is not the identity: a key
      // longer than the 128-character storage bound (two keys can share the
      // prefix), a key that had to be re-tagged for the wire (token-shaped, so
      // its export spelling differs from itself), and an id that was renamed.
      // A key that fits records nothing: minting `origin: 'priority'` for it made
      // a CSV/JSON round-trip change the document.
      const keepOriginRaw = String((inc as AnyRecord)?.origin ?? '').trim();
      const keepOrigin = keepOriginRaw ? keepOriginRaw
        : finalId !== fullId || fullId !== id || originForWire(fullId) !== fullId ? literalForeignIdentity(fullId) : '';
      // Register the origin-bearing copy in byPair too — the exact-pair
      // branch above compares recorded origins to tell same-named keys
      // apart, and a minted definition without its origin in the pair map
      // silently merges every later key sharing its truncated id.
      const finalDef = keepOrigin ? { ...def, origin: keepOrigin } : def;
      kept.push(finalDef);
      byPair.set(finalId + '|' + scope, finalDef);
      claimed.add(pairOf2(finalId, scope));
    }
    return { defs: kept, skipped, renameByPair, renamed };
  }
  // `internal` marks a payload written by this same build (the CSV appendix):
  // its custom-attribute identities are already internal, so the foreign
  // definition merge/rebind must not run — it would add provenance markers
  // that were never in the document.
  function importGraphData(data: any, label, append, internal = false){
    // A blank or non-graph input ({}, an empty <graphml>, bare prose as DOT,
    // a truncated file) must never reach the document: replacing with zero
    // nodes destroys it silently. Fail loudly, change nothing.
    if(!isRecord(data)){
      toast(I18N.t('import_failed', { msg: I18N.t('err_empty_graph') }));
      return;
    }
    // The editor's own JSON exports are records with a nodes array — an
    // explicitly empty one is a valid empty document and round-trips.
    if(!Array.isArray(data.nodes)){
      toast(I18N.t('import_failed', { msg: I18N.t('err_empty_graph') }));
      return;
    }
    // A NON-EMPTY nodes array in which not a single entry is a record can
    // only sanitize down to nothing — reject it instead of wiping the
    // document. (sanitizeState keeps exactly the record entries, so this
    // check matches the sanitized outcome without double work.)
    if(data.nodes.length > 0 && !data.nodes.some(isRecord)){
      toast(I18N.t('import_failed', { msg: I18N.t('err_no_valid_nodes') }));
      return;
    }
    // A REPLACEMENT document with zero nodes can never carry edges: dangling edges
    // are dropped on every path in the app, so the editor's own exports won't have
    // them either. An empty nodes array with a non-empty edge list is input whose
    // edges are all meaningless — reject it instead of wiping the document with a
    // success toast.
    //
    // Append is a different question. Its endpoints may all be nodes the HOST
    // already has, so `{nodes: [], edges: [{from:'h1', to:'h2'}]}` is a perfectly
    // good request to connect two existing nodes — and the guard rejected it as an
    // empty graph. The invariant it protects (no edge may dangle) belongs to the
    // replacement path, which is the only one that can destroy a document.
    if(!append && data.nodes.length === 0 && Array.isArray(data.edges) && data.edges.length > 0){
      toast(I18N.t('import_failed', { msg: I18N.t('err_empty_graph') }));
      return;
    }
    // A replacement document starts a fresh edge list: the previous document's
    // "Show more" expansion must not decide how many rows of the new one get
    // rendered.
    if(!append) resetEdgeListPagination();
    const graph = data as AnyRecord;
    if(!append && !internal && isRecord(graph)){
      const customAttributes = graph.customAttributes;
      if(Array.isArray(customAttributes)){
        const { defs, skipped, renameByPair, renamed } = capCustomDefinitions(customAttributes, []);
        if(skipped) toast(I18N.t('attribute_import_skipped', { n: skipped }));
        if(renamed) toast(I18N.t('attribute_scope_renamed', { n: renamed }));
        // Same rule as append: re-created definitions bind the payload's
        // values to the resolved id — otherwise the values strand on the
        // carried id and are lost.
        const remapped = remapImportedCustomValues(graph, renameByPair);
        graph.graphCustom = remapped.graphCustom;
        graph.nodes = remapped.nodes;
        graph.edges = remapped.edges;
        graph.settings = remapped.settings;
        graph.customAttributes = defs;
      }
    }
    if(append){ appendImportedGraph(graph, label); }
    else { replaceWithImportedGraph(graph, label); }
  }
  async function pasteFromClipboard(format){
    try{
      const text = await navigator.clipboard.readText();
      if(!text || !text.trim()){ toast(I18N.t('clipboard_empty')); return; }
      assertImportTextSize(text, format);
      const append = $('#optImportAppend')?.checked;
      // A partial appendix is a PATCH: it restores only its own sections and
      // keeps the rest of the graph, so Append is ignored for it. File import
      // asks before doing that; clipboard paste used to apply it silently, so
      // pasting a nodes-only file with Append checked replaced the host's nodes
      // (and its now-dangling edges) with no warning at all.
      if(isCsvFormat(format)){
        const info = csvAppendixInfo(text);
        if((info.state === 'partial' || info.state === 'invalid')
          && (state.nodes.length || state.edges.length)
          && !await uiConfirm(importReplacementMessage(format, matrixImportMode(), info),
            {danger: true, confirmLabel: I18N.t('import_btn')})) return;
      }
      if(format === 'json'){
        const data = JSON.parse(text);
        importGraphData(decodeForeignGraphJson(data), 'JSON', append);
      } else if(format === 'dot'){
        const parsed = parseDot(text, { units: dotUnitsChoice() });
        importGraphData(parsed, 'DOT', append);
        // A file from an older GEP carries pixels in `pos` while its node sizes
        // are inches; the parser rescales those (46-dot-core.ts `dotGraphUnits`)
        // and flags it, and the reader deserves to know why the nodes sit far
        // apart rather than discovering it through Fit.
        if(parsed && (parsed as any).legacyPixels){
          toast(I18N.t('dot_legacy_units', { f: DOT_UNITS_PER_INCH }));
        }
      } else if(format === 'graphml'){
        importGraphData(parseGraphml(text), 'GraphML', append);
      } else if(format === 'edges-csv'){
        importEdgesCsv(text, append);
      } else if(format === 'matrix-csv'){
        importMatrixCsv(text, append);
      } else if(format === 'nodes-csv'){
        importNodesCsv(text, append);
      }
    } catch(err){ toast(I18N.t('paste_failed', {msg: err.message})); }
  }
  // `openQuote` reports a quoted field that never closed. Only text CUT inside a
  // quoted cell can produce it (every export writes balanced quotes), so the
  // caller treats it as proof of truncation instead of importing the tail as
  // ordinary data — a cut in the middle of a JSON value otherwise became an
  // absent field and the row was applied as if it had been written that way.
  function parseCsv(text, rowStarts: number[] | null = null, state: { openQuote?: boolean } | null = null){
    const rows = [];
    let row = [], field = '', inQuotes = false;
    // Keep the original text: `rowStarts` records each row's offset so the
    // preview can slice at the appendix without confusing quoted newlines.
    const offset = text.charCodeAt(0) === 0xfeff ? 1 : 0;
    let rowStart = offset;
    for(let i = offset; i < text.length; i++){
      const c = text[i];
      if(inQuotes){
        if(c === '"'){ if(text[i+1] === '"'){ field += '"'; i++; } else inQuotes = false; }
        else field += c;
      } else {
        if(c === '"') inQuotes = true;
        else if(c === ','){ row.push(field); field = ''; }
        else if(c === '\r'){ /* skip */ }
        else if(c === '\n'){
          row.push(field); rows.push(row); rowStarts?.push(rowStart);
          row = []; field = ''; rowStart = i + 1;
        }
        else field += c;
      }
    }
    if(field || row.length){ row.push(field); rows.push(row); rowStarts?.push(rowStart); }
    // A trailing newline leaves `inQuotes` false; a cut inside a quoted cell
    // leaves it true. That single flag distinguishes "the file ended" from
    // "the file was cut", which is the whole difference between importing a
    // document and importing a fragment of one.
    if(state){ state.openQuote = inQuotes; }
    return rows.map(cells => cells.map(csvUnescapeCell));
  }
  // Every CSV importer used to write straight into state.nodes/state.edges, so
  // it bypassed everything sanitizeState guarantees: the 3000/8000 caps, label
  // length, colour/shape/stroke validation and dangling-edge removal. A 4,000
  // row nodes CSV therefore produced a 4,000-node document that silently shrank
  // to 3,000 on the next reload. All CSV paths now funnel through the same
  // sanitizer as JSON/GraphML imports.
  function commitCsvGraph(nodes, edges, label) {
    const sane = sanitizeState({
      title: state.title, mode: state.mode, selectTool: state.selectTool,
      selectCombine: state.selectCombine, nextNode: state.nextNode, nextEdge: state.nextEdge,
      nodes, edges, customAttributes: state.customAttributes,
      graphCustom: state.graphCustom,
      settings: state.settings, viewBox: currentCamera()
    });
    const droppedNodes = nodes.length - sane.nodes.length;
    const droppedEdges = edges.length - sane.edges.length;
    state = {...state, ...sane, selected: null, selection: {nodes: [], edges: []}};
    invalidateGraphIndex();
    invalidateSelectionCache();
    pushHistory(label); queueRender(true, true); saveSoon();
    return { droppedNodes, droppedEdges };
  }
  function csvImportToast(imported: number, dropped: number, skipped: number, limit: number, key: string, renamed = 0, note = '') {
    // One toast, not a stack of four: the import reports itself once, and the
    // rename / interpretation notes are appended rather than pushed on top of
    // the summary.
    const suffix = (renamed > 0 ? ' · ' + I18N.t('csv_ids_renamed', {n: renamed}) : '')
      + (note ? ' · ' + note : '');
    if(dropped > 0){ toast(I18N.t('csv_import_capped', {imported, dropped, limit}) + suffix); return; }
    if(skipped > 0){ toast(I18N.t('csv_import_skipped', {imported, skipped}) + suffix); return; }
    toast(I18N.t(key, {n: imported}) + suffix);
  }
  // Allocate ids for a CSV import so that no row can take an id that a *later*
  // row declares explicitly.
  //
  // Two separate bugs met here. First the id was taken raw and only then
  // sanitized, so a cell `e!1` became `e1` after the fact and collided with a
  // real `e1` — the rename happened where nothing could report it. Second, the
  // allocator only knew the ids it had already handed out, so with rows
  // [implicit, e2] the first row took `e2` and the second was pushed aside: the
  // row that *declared* the id lost it to a row that had not.
  //
  // So: sanitize first, reserve every declared id up front, and let the
  // generated ones fill the gaps. `renamed` counts rows that did not keep the id
  // they asked for (or that declared none and took a generated one), which is
  // what the toast reports — each rename, not just the first.
  function reserveCsvIds(rows, idIndex, prefix, stateNext, existing, sanitize) {
    const declared = rows.map(row => (idIndex >= 0 ? String(row[idIndex] ?? '').trim() : ''));
    // An explicit id that is already in the document cannot be handed out again:
    // the sanitizer would drop one of the two holders. Existing ids are not
    // "declared", so the replay below never yields them to a CSV row either.
    const taken = new Set<string>(existing);
    for(const cell of declared){ const sane = sanitize(cell); if(cell) taken.add(sane); }
    const seen = new Set<string>(existing);
    // The generated counter is a NUMBER, and it used to be incremented without
    // bound. `state.nextNode`/`nextEdge` are derived from the ids in the
    // document, so a node legitimately named `n9007199254740992` put the
    // counter at 2^53: `gen++` stopped advancing and the `do/while` below span
    // forever — an infinite loop on the main thread, i.e. a frozen tab.
    //
    // So the counter is treated as a hint, not a guarantee: it only runs while
    // it stays in safe-integer range, and if it exhausts that range (or the
    // generated id is somehow still taken) the search falls back to probing a
    // suffixed form, which always terminates.
    let renamed = 0, gen = Number.isSafeInteger(stateNext) && stateNext > 0 ? stateNext : 1;
    return {
      renamed: () => renamed,
      next(index: number) {
        const cell = declared[index];
        const wanted = cell ? sanitize(cell) : '';
        if(wanted && !seen.has(wanted)){ seen.add(wanted); return wanted; }
        let id = '';
        while(gen < Number.MAX_SAFE_INTEGER - 1){
          const candidate = sanitize(prefix + gen++);
          if(!taken.has(candidate) && !seen.has(candidate)){ id = candidate; break; }
        }
        if(!id){
          // Counter exhausted (or every value in range is occupied): probe a
          // deterministic suffix instead of spinning.
          let probe = 1;
          do { id = sanitize(prefix + probe); probe++; } while(taken.has(id) || seen.has(id));
        }
        seen.add(id); taken.add(id); renamed++;
        return id;
      }
    };
  }
  function importEdgesCsv(text, append){
    // An unedited app export is a complete document; its appendix restores
    // every field. Files without one keep the legacy partial behaviour.
    const csvParts = splitCsvDocument(parseCsv(text));
    const docStatus = importCsvDocument(csvParts.sections, append);
    if(docStatus !== 'absent') return;
    const rows = csvParts.main;
    if(rows.length < 2){ toast(I18N.t('no_edge_data')); return; }
    const header = rows[0].map(h => h.toLowerCase().trim());
    const idx = name => header.indexOf(name);
    const iId = idx('id'), iFrom = idx('source_id') >= 0 ? idx('source_id') : idx('from'), iTo = idx('target_id') >= 0 ? idx('target_id') : idx('to');
    const iWeight = idx('weight'), iLabel = idx('label'), iDirected = idx('directed'), iType = idx('type');
    const iColor = idx('color'), iStrokeSize = idx('stroke_size'), iStrokeStyle = idx('stroke_style'), iArrowSize = idx('arrow_size');
    // The exporter has always written these two columns; the reader ignored them,
    // so an edge's label colour and size were lost on every CSV round trip.
    const iLabelColor = idx('label_color'), iLabelSize = idx('label_size');
    if(iFrom < 0 || iTo < 0){ toast(I18N.t('csv_needs_cols')); return; }
    const labelToId = new Map(state.nodes.map(n => [n.label, n.id]));
    const idSet = new Set(state.nodes.map(n => n.id));
    const resolveNode = val => {
      if(!val) return null;
      if(idSet.has(val)) return val;
      if(labelToId.has(val)) return labelToId.get(val);
      return null;
    };
    const initialEdges = append ? state.edges.length : 0;
    const edges: GraphEdge[] = append ? state.edges.slice() : [];
    // An imported id that is already taken must not silently rename an existing
    // edge: the sanitizer names the *second* holder, which used to be the old
    // edge, so an import could rewrite the document it was appending to. Claims
    // are tracked here and the newcomer yields instead, with a count the toast
    // reports. Same rule for the generated `e<N>` fallback.
    const bodyRows = rows.slice(1);
    const edgeIds = reserveCsvIds(bodyRows, iId, 'e', state.nextEdge, edges.map(e => e.id), v => safeId(v, 'e'));
    let parsed = 0, skipped = 0;
    for(let r = 1; r < rows.length; r++){
      const row = rows[r]; if(!row.length || (row.length === 1 && !row[0])) continue;
      const from = resolveNode(row[iFrom]); const to = resolveNode(row[iTo]);
      if(!from || !to){ skipped++; continue; }
      const e: GraphEdge = {
        id: edgeIds.next(r - 1),
        // `from`/`to` are what the state model and the sanitizer read; `source`
        // and `target` are only export aliases, so writing those two would make
        // the sanitizer drop the edge without an error.
        from, to,
        weight: iWeight >= 0 ? String(row[iWeight] ?? '').slice(0,50) : '',
        label: (iLabel >= 0 ? row[iLabel] : '') || '',
        direction: iDirected >= 0 ? normalizeDirection(row[iDirected]) : normalizeDirection((state.settings as any).direction ?? state.settings.directed),
        directed: ((iDirected >= 0 ? normalizeDirection(row[iDirected]) : normalizeDirection((state.settings as any).direction ?? state.settings.directed)) !== 'undirected' as any),
        type: (iType >= 0 ? row[iType] : '') || ''
      };
      if(iColor >= 0 && row[iColor]) e.color = row[iColor];
      // A parsed number, not a truthy one. `parseFloat(cell) || 2.4` treats 0 the same
      // as an unparseable cell, so an edge exported with an inherited zero-width
      // stroke came back visible at 2.4 — 0 is a width the model allows and the
      // exporter writes. NaN is what "could not parse" looks like.
      const numCell = (cell, fallback) => { const n = parseFloat(cell); return Number.isFinite(n) ? n : fallback; };
      if(iStrokeSize >= 0 && row[iStrokeSize]) e.strokeSize = clamp(numCell(row[iStrokeSize], 2.4), 0, 20);
      if(iStrokeStyle >= 0 && row[iStrokeStyle]) e.strokeStyle = row[iStrokeStyle];
      if(iArrowSize >= 0 && row[iArrowSize]) e.arrowSize = clamp(numCell(row[iArrowSize], DEFAULT_ARROW_SIZE), ARROW_SIZE_MIN, ARROW_SIZE_MAX);
      if(iLabelColor >= 0 && /^#[0-9a-f]{6}$/i.test(row[iLabelColor] || '')) e.labelColor = row[iLabelColor];
      if(iLabelSize >= 0 && row[iLabelSize]) e.labelSize = clamp(numCell(row[iLabelSize], 12), 4, 72);
      edges.push(e); parsed++;
    }
    if(parsed === 0 && !append){ toast(I18N.t('csv_nothing_parsed')); return; }
    const { droppedEdges } = commitCsvGraph(state.nodes, edges, 'import edges csv');
    csvImportToast(state.edges.length - initialEdges, droppedEdges, skipped, 8000, 'imported_n_edges', edgeIds.renamed());
  }
  // The reader cannot infer direction from a matrix, so it applies the one
  // interpretation the user selected (see matrixImportMode). Every populated
  // cell becomes a list of edges in `cells` mode; in `mirror` mode a pair of
  // symmetric cells with identical weights becomes ONE undirected edge per
  // weight. Cells without a matching mirror (different weights, a one-sided
  // cell, or a self-loop) keep the literal reading and use the graph's default
  // direction. A symmetric pair that is *not* collapsed is reported in the
  // toast, because two directed edges and one undirected edge are the same
  // bytes in this format — no import can recover which one was exported.
  function importMatrixCsv(text, append, mode: MatrixImportMode = matrixImportMode()){
    const csvParts = splitCsvDocument(parseCsv(text));
    const docStatus = importCsvDocument(csvParts.sections, append);
    if(docStatus !== 'absent') return;
    const rows = csvParts.main;
    if(rows.length < 2){ toast(I18N.t('no_matrix_data')); return; }
    const labels = rows[0].slice(1);
    const labelToId = new Map(state.nodes.map(n => [n.label, n.id]));
    const idSet = new Set(state.nodes.map(n => n.id));
    // Matrix rows and columns are written as *labels* (see matrixCsv), so an
    // endpoint has to resolve to a live node id before an edge is created.
    // Unknown endpoints are skipped here rather than handed to the sanitizer:
    // the sanitizer would drop the edge anyway, but then the import would
    // report a full import while edges silently vanished. Skipping keeps the
    // "skipped" count — and the toast — true.
    const resolveNode = val => {
      if(!val) return null;
      if(idSet.has(val)) return val;
      if(labelToId.has(val)) return labelToId.get(val);
      return null;
    };
    // A matrix is recognizable for this document only when it is exactly a
    // (possibly all-empty) adjacency matrix of live nodes: every column's
    // endpoint resolves and at least one data row's endpoint resolves. This
    // is the shape of the editor's own export, including its all-empty
    // cells. Anything else — a header with an unknown column, a populated
    // cell forcing a skip — is not this document's matrix; committing zero
    // edges from it would clear the existing ones.
    const resolvableColumns = labels.reduce((n, l) => n + (resolveNode(l) != null ? 1 : 0), 0);
    const initialEdges = append ? state.edges.length : 0;
    const edges: GraphEdge[] = append ? state.edges.slice() : [];
    type MatrixCell = { from: string; to: string; weights: string[] };
    const cells: MatrixCell[] = [];
    let skipped = 0, validRows = 0;
    for(let r = 1; r < rows.length; r++){
      const row = rows[r]; if(!row.length) continue;
      const fromId = resolveNode(row[0]);
      if(!fromId){ if(row.slice(1).some(v => (v || '').trim())) skipped++; continue; }
      // A data row whose endpoint resolves is a recognizable adjacency row —
      // an all-empty one is how the editor exports an edgeless document. It
      // must round-trip in replace mode (zero edges), not be refused.
      validRows++;
      for(let c = 1; c < row.length; c++){
        const val = (row[c] || '').trim();
        if(!val) continue;
        if(c - 1 >= labels.length){
          // A populated cell beyond the header's width: the editor never
          // writes one, and silently ignoring it would let a malformed
          // file commit a zero-edge replace over the existing edges.
          // Count it as skipped like any other unhonorable cell.
          skipped++;
          continue;
        }
        const toId = resolveNode(labels[c-1]);
        if(!toId){ skipped++; continue; }
        const weights = val.split(/[;,\n\r]+/).map(v => v.trim()).filter(v => v !== '');
        if(weights.length === 0){
          // A separator-only cell (";") splits into no weights at all. It
          // was populated and unhonorable — count it, never let it vanish
          // from the accounting (or the empty-graph guard accept it).
          skipped++;
          continue;
        }
        cells.push({from: fromId, to: toId, weights});
      }
    }
    // Resolve the ambiguity before creating any edge. JSON is the only exact
    // format; these two readings are both guesses, so the toast says which one
    // was applied whenever a symmetric pair was involved.
    const dir = normalizeDirection((state.settings as any).direction ?? state.settings.directed);
    const keyOf = (from: string, to: string) => JSON.stringify([from, to]);
    const byKey = new Map<string, number[]>();
    cells.forEach((cell, i) => {
      const key = keyOf(cell.from, cell.to);
      const list = byKey.get(key);
      if(list) list.push(i); else byKey.set(key, [i]);
    });
    const sameWeights = (a: string[], b: string[]) => a.length === b.length && a.every((w, i) => w === b[i]);
    const consumed = new Set<number>(), symmetricSeen = new Set<number>();
    let parsed = 0, mirroredPairs = 0, ambiguousPairs = 0;
    const pushEdge = (from: string, to: string, weight: string, undirected: boolean) => {
      const d = undirected ? 'undirected' : dir;
      edges.push({ id:'e' + (state.nextEdge + parsed), from, to, weight: weight.slice(0,50), label:'', directed: (d !== 'undirected') as any, direction: d as any, type:'' });
      parsed++;
    };
    for(let i = 0; i < cells.length; i++){
      if(consumed.has(i)) continue;
      const cell = cells[i];
      // A self-loop has no distinct mirror cell, so it can never be collapsed.
      const partner = cell.from === cell.to ? undefined
        : (byKey.get(keyOf(cell.to, cell.from)) || []).find(j =>
            !consumed.has(j) && j !== i && sameWeights(cells[j].weights, cell.weights));
      if(partner !== undefined && mode === 'mirror'){
        consumed.add(i); consumed.add(partner);
        mirroredPairs++;
        for(const w of cell.weights) pushEdge(cell.from, cell.to, w, true);
        continue;
      }
      if(partner !== undefined && !symmetricSeen.has(i) && !symmetricSeen.has(partner)){
        // Literal reading: both cells stay edges, but warn that the same file
        // could just as well have described one undirected edge.
        ambiguousPairs++; symmetricSeen.add(i); symmetricSeen.add(partner);
      }
      for(const w of cell.weights) pushEdge(cell.from, cell.to, w, false);
    }
    // Commit zero edges only when the file says "empty graph": rows of live
    // nodes over live columns, and no populated byte anywhere that was not
    // honored — every populated cell is parsed into an edge, or counted as
    // skipped (beyond the header width, unknown column, or a separator-only
    // cell that splits into no weights). parsed === 0 with skipped === 0
    // therefore means wholly empty cells: the editor's own edgeless export.
    // Anything else is refused and the document is preserved.
    const recognizable = labels.length > 0 && resolvableColumns === labels.length
      && validRows > 0 && skipped === 0;
    if(parsed === 0 && !append && !recognizable){ toast(I18N.t('csv_nothing_parsed')); return; }
    const { droppedEdges } = commitCsvGraph(state.nodes, edges, 'import matrix csv');
    const note = mirroredPairs > 0 ? I18N.t('matrix_mirror_applied', {n: mirroredPairs})
      : ambiguousPairs > 0 ? I18N.t('matrix_pairs_ambiguous', {n: ambiguousPairs}) : '';
    csvImportToast(state.edges.length - initialEdges, droppedEdges, skipped, 8000, 'imported_n_edges', 0, note);
  }
  function importNodesCsv(text, append){
    const csvParts = splitCsvDocument(parseCsv(text));
    const docStatus = importCsvDocument(csvParts.sections, append);
    if(docStatus !== 'absent') return;
    const rows = csvParts.main;
    if(rows.length < 2){ toast(I18N.t('no_node_data')); return; }
    const header = rows[0].map(h => h.toLowerCase().trim());
    const idx = name => header.indexOf(name);
    const iOrder = idx('order'), iId = idx('id'), iLabel = idx('label'), iX = idx('x'), iY = idx('y');
    const iShape = idx('shape'), iColor = idx('color'), iType = idx('type');
    const iWidth = idx('width'), iHeight = idx('height');
    const iStrokeColor = idx('stroke_color'), iStrokeSize = idx('stroke_size'), iStrokeStyle = idx('stroke_style');
    const iLabelColor = idx('label_color'), iLabelSize = idx('label_size');
    const iLabelPos = idx('label_position'), iLabelFont = idx('label_font');
    const initialNodes = append ? state.nodes.length : 0;
    // Missing orders fall back to the position in the imported file, which is
    // 0-based in replace mode (the old list is gone) and continues after the
    // existing nodes in append mode.
    const orderBase = append ? state.nodes.length : 0;
    const nodes: GraphNode[] = append ? state.nodes.slice() : [];
    const bodyRows = rows.slice(1);
    const nodeIds = reserveCsvIds(bodyRows, iId, 'n', state.nextNode, append ? state.nodes.map(n => n.id) : [], v => safeId(v, 'n'));
    let parsed = 0;
    for(let r = 1; r < rows.length; r++){
      const row = rows[r]; if(!row.length || (row.length === 1 && !row[0])) continue;
      // parseInt() || fallback turned a legitimate order of 0 into "missing",
      // so a replaced 3-node graph came back as orders 3,1,2.
      const orderCell = iOrder >= 0 ? String(row[iOrder] ?? '').trim() : '';
      const parsedOrder = orderCell === '' ? NaN : parseInt(orderCell, 10);
      const n: GraphNode = {
        id: nodeIds.next(r - 1),
        label: (iLabel >= 0 ? row[iLabel] : '') || '',
        x: iX >= 0 ? parseFloat(row[iX]) || 0 : 0,
        y: iY >= 0 ? parseFloat(row[iY]) || 0 : 0,
        shape: (iShape >= 0 ? row[iShape] : '') || '',
        color: (iColor >= 0 ? row[iColor] : '') || '',
        type: (iType >= 0 ? row[iType] : '') || '',
        order: Number.isFinite(parsedOrder) ? Math.max(0, Math.trunc(parsedOrder)) : orderBase + parsed
      };
      // Only the columns the file actually carries are set, so an older CSV — or a
      // hand-written one — still leaves the rest inheriting as before.
      const num = (i, lo, hi) => (i >= 0 && String(row[i] ?? '').trim() !== '' && Number.isFinite(parseFloat(row[i])) ? clamp(parseFloat(row[i]), lo, hi) : undefined);
      const col = (i) => (i >= 0 ? String(row[i] ?? '').trim() : '');
      const w = num(iWidth, 10, 300), h = num(iHeight, 10, 300);
      if(w !== undefined) (n as AnyRecord).width = w;
      if(h !== undefined) (n as AnyRecord).height = h;
      if(col(iStrokeColor)) (n as AnyRecord).strokeColor = col(iStrokeColor);
      const ss = num(iStrokeSize, 0, 20); if(ss !== undefined) (n as AnyRecord).strokeSize = ss;
      if(col(iStrokeStyle)) (n as AnyRecord).strokeStyle = col(iStrokeStyle);
      if(col(iLabelColor)) (n as AnyRecord).labelColor = col(iLabelColor);
      const ls = num(iLabelSize, 4, 72); if(ls !== undefined) (n as AnyRecord).labelSize = ls;
      if(col(iLabelPos)) (n as AnyRecord).labelPosition = col(iLabelPos);
      if(col(iLabelFont)) (n as AnyRecord).labelFont = col(iLabelFont);
      nodes.push(n); parsed++;
    }
    // Replace mode replaces the whole document, exactly as it did before the
    // sanitizer funnel: carrying the previous edges over would leave them
    // attached to nodes that no longer exist — and because the sanitizer only
    // drops *unknown* endpoints, an old edge whose id happens to match a new
    // node survived as a stale connection.
    if(parsed === 0){ toast(I18N.t('csv_nothing_parsed')); return; }
    const replacedEdges = append ? 0 : state.edges.length;
    const { droppedNodes } = commitCsvGraph(nodes, append ? state.edges : [], 'import nodes csv');
    csvImportToast(state.nodes.length - initialNodes, droppedNodes, 0, 3000, 'imported_n_nodes', nodeIds.renamed());
    if(replacedEdges > 0) toast(I18N.t('csv_nodes_replaced_edges', {n: state.nodes.length, e: replacedEdges}));
  }

  // <data> elements that are DIRECT children of el. querySelectorAll('data')
  // would also match descendants — a node's <data> leaked into the graph map
  // and could overwrite document-wide values.
  function graphmlChildData(el): { key: string, text: string }[] {
    const items: { key: string, text: string }[] = [];
    const root = el && el.nodeType === 9 ? el.documentElement : el; // document → root element
    if(!root || !root.children) return items;
    for(const child of root.children){
      if((child.localName || child.tagName) === 'data'){
        // Verbatim: custom values are user data (' keep me ' is not 'keep me').
        // Numeric and boolean coercion trims for parsing itself; nothing here
        // may trim, or a round-trip silently edits a stored string.
        items.push({ key: child.getAttribute('key') || '', text: child.textContent || '' });
      }
    }
    return items;
  }

  function graphmlDataMapById(el): AnyRecord {
    const map: AnyRecord = Object.create(null);
    for(const { key, text } of graphmlChildData(el)) map[key] = text;
    return map;
  }
  // Read the data belonging to *one element*, on *one scope*.
  //
  // Two rules, both learned from bugs that silently corrupted settings:
  //
  //  1. Only this element's own <data> children. `querySelectorAll` is
  //     depth-first, so reading a <graph> that way also collected every <node>'s
  //     data; a node property whose key was unknown on the graph scope then fell
  //     through to its raw id and could overwrite a graph setting.
  //  2. A key that is not a built-in field *on this scope* contributes nothing.
  //     There is no fallback to the raw key id: an id is not a field name. The
  //     fallback existed to rescue undeclared keys, but it made every custom
  //     attribute whose id resembled a setting behave like one.
  //
  // `fieldFor` maps `${keyId}|${scope}` to the built-in field it feeds there, or
  // to '' when the declaration feeds none (a definition, or a shadowed spelling).
  // Presence in the map is what matters, so `hasOwnProperty` — never `||`.
  function graphmlDataMap(el, fieldFor, forWhom, rankFor = {}): AnyRecord {
    const map: AnyRecord = {};
    // Which declaration currently holds each field, and how strong it is — the
    // same precedence rule the defaults use, for the same reason: `weight` and
    // its alias `value` are one property, so two <data> entries stating it must
    // compete rather than let document order decide.
    const held: Record<string, number> = {};
    for(const d of Array.from(el.children) as Element[]){
      if(d.tagName.toLowerCase() !== 'data') continue;
      const slot = `${d.getAttribute('key') || ''}|${forWhom}`;
      if(!Object.prototype.hasOwnProperty.call(fieldFor, slot)) continue;
      const name = fieldFor[slot];
      if(!name) continue; // declared, but not a built-in field on this scope
      // Keyed by *field*, not by the spelling that carried it: `fillcolor` and
      // `color` are one property, and a map keyed by spelling made them two.
      const entry = fieldForName(forWhom, name);
      const field = entry ? entry.field : name;
      const strength = rankFor[slot] ?? 1;
      if(held[field] !== undefined && held[field] < strength) continue;
      map[field] = d.textContent.trim();
      held[field] = strength;
    }
    return map;
  }
  // "Did the element state a value for any of these fields?" — as opposed to
  // leaving them out. An explicit empty <data/> is a stated value, which is why
  // this asks about presence rather than truthiness.
  function hasAny(record, ...fields){
    return fields.some(field => Object.prototype.hasOwnProperty.call(record, field));
  }
  // How to turn a raw GraphML string into a property value, per field. One table
  // for both readers — <data> on an element and <default> on a key — because they
  // are the same conversion and must not diverge.
  const FIELD_PARSERS: Record<string, (raw: string) => unknown> = {
    'shape': raw => parseShape(raw) || undefined,
    'color': raw => colorOrUndef(raw),
    'strokeColor': raw => colorOrUndef(raw),
    'strokeSize': raw => num(raw, 2.2, 0, 20),
    'strokeStyle': raw => parseStrokeStyle(raw) || undefined,
    'labelColor': raw => colorOrUndef(raw),
    'labelSize': raw => num(raw, 13, 4, 72),
    'labelPosition': raw => parseLabelPosition(raw) || undefined,
    'width': raw => nodeSizeFromGraphml(raw),
    'height': raw => nodeSizeFromGraphml(raw),
    // Edge values carry their own fallbacks; one parser serves both scopes
    // because the ranges are the same shape and the defaults only differ where
    // the property has a different natural size.
    'arrowSize': raw => num(raw, DEFAULT_ARROW_SIZE, ARROW_SIZE_MIN, ARROW_SIZE_MAX),
    'weight': raw => String(raw),
    'type': raw => String(raw),
    'direction': raw => parseDirection(raw),
  };
  // Properties that live directly on GraphNode/GraphEdge and take their value
  // verbatim. Kept separate from FIELD_PARSERS because there is nothing to parse.
  const NODE_PASSTHROUGH = ['type'] as const;
  const EDGE_PASSTHROUGH = ['type'] as const;

  // Read a field out of a map built from <data> or from <default>. Both are keyed
  // by *field* (graphmlDataMap resolves the spelling through the model), so this
  // is a plain lookup — and, crucially, a lookup that cannot miss an alias: by
  // the time a value is here, the alias has already been folded into its field.
  // Returns undefined when the element states nothing, so callers can tell
  // "absent" from "present but empty".
  function rawField(record, _scope, field){
    return Object.prototype.hasOwnProperty.call(record, field) ? record[field] : undefined;
  }
  // Parse QVGE font descriptor: "Family,Size,-1,5,weight,italic,underline,strikeout,0,0"
  // Returns {family, size}
  function parseQvgeFont(raw){
    const s = String(raw || '').trim();
    if(!s) return null;
    // If it's a simple font name (no comma), return as-is with default size
    if(!s.includes(',')) return { family: s, size: null };
    const parts = s.split(',').map(p => p.trim());
    const family = parts[0] || 'Inter';
    const size = parseInt(parts[1], 10);
    return { family: family.slice(0, 60), size: (size > 0 && size <= 72) ? size : null };
  }
  // QVGE integer enum mappings
  function parseLabelPosition(raw){
    const s = String(raw || '').toLowerCase();
    if(['center','top','bottom','left','right'].includes(s)) return s;
    const n = parseInt(s, 10);
    // QVGE enum: 0=center, 1=top, 2=bottom, 3=left, 4=right
    if([0,1,2,3,4].includes(n)) return ['center','top','bottom','left','right'][n];
    return '';
  }
  function parseLabelsPolicy(raw){
    const s = String(raw || '').toLowerCase();
    if(['auto','on','off'].includes(s)) return s;
    const n = parseInt(s, 10);
    // QVGE enum: 0=off, 1=on, 2=auto
    if([0,1,2].includes(n)) return ['off','on','auto'][n];
    return '';
  }
  function parseDirection(raw){
    const s = String(raw || '').toLowerCase().trim();
    // QVGE: "directed" = one-way, "undirected" = no arrows, "mutual" = bidirectional (both arrows)
    if(s === 'undirected' || s === 'none' || s === 'false' || s === '0') return 'undirected';
    if(s === 'mutual' || s === 'both' || s === 'bidirected') return 'mutual';
    // "directed", "true", "1", "forward", or edgedefault="directed" (default)
    return 'directed';
  }
  function parseGraphml(text){
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    if(doc.querySelector('parsererror')) throw new Error(I18N.t('err_invalid_graphml'));
    const graphmlTypes = ['boolean','int','long','float','double','string'];
    const customAttributes: GraphState['customAttributes'] = [];
    // Ids the incoming payload itself uses — a mint may never hand one out to
    // another definition in this file, or a fresh mint collides with a later
    // key of the file that was meant to keep its id.
    const fileKeyIds = new Set<string>();
    // Definition ids handed out by THIS FILE, claiming exactly once: anything
    // that takes an id takes it through this set (or gets a fresh mint), so
    // one file can never hand the same id to two distinct properties and
    // overwrite the first property's values with the second's.
    const resolvedDefIds = new Set<string>();
    // What this import learned about its own definitions: which raw key id
    // carried each property. Values and key defaults are bound through this,
    // so a re-created definition still collects its <data> values.
    const defBindings: { id: string; scope: 'graph' | 'node' | 'edge' | 'all'; type: string; keyId: string; defaultValue?: CustomAttributeValue }[] = [];
    // ---- GraphML keys: one explicit model, then readers ----
    //
    // Everything about <key> is decided once, here, into `keyRoles`. The readers
    // below (data values, <default> values, custom definitions) only consult that
    // model; none of them re-derives a rule. That is deliberate: every defect in
    // this area came from two places computing the same thing slightly
    // differently — most often one verdict applied to several scopes, when a key
    // for="all" genuinely has a different role on each.
    const KEY_SCOPES = ['graph', 'node', 'edge'] as const;
    type KeyScope = typeof KEY_SCOPES[number];
    // What a single declaration means for one scope it applies to.
    //   canonical — written by our exporter, and spelled the way we spell it
    //   alias     — carries one of our field names under another id or spelling,
    //               so its value feeds that field
    //   shadowed  — a name that only collides with a canonical one after case
    //               folding; it must not overwrite that field
    //   definition— the user's own attribute
    //   ignored   — declares nothing we can use
    type KeyRole = 'canonical' | 'alias' | 'shadowed' | 'definition' | 'ignored';
    interface KeyInfo {
      keyId: string;
      /** attr.name exactly as written, empty when the key has none. */
      rawName: string;
      /** GraphML `for`, defaulting to "all" as the spec says. */
      forWhom: string | 'all';
      /** Per scope: what this declaration does there. Absent = does not apply. */
      roles: Partial<Record<KeyScope, KeyRole>>;
      /** Id to record for a definition (a de-collided key remembers its own). */
      definitionId: string;
      /** qvge:origin of a key written by our exporter — the foreign key id the
          definition was minted from. Empty for everything else. */
      origin: string;
      /** True when this declaration contributes a user definition on some scope. */
      isDefinition: boolean;
      /** True when the declaration is a declared foreign or stamped key — such a
          key defines eagerly, values or not (it IS a property). */
      eager: boolean;
      type: string;
    }
    const graphEl = doc.querySelector('graphml');
    const keyEls = [...doc.querySelectorAll('key')];
    for(const k of keyEls){ const kid = k.getAttribute('id'); if(kid) fileKeyIds.add(kid); }

    // -- Provenance: is this document one of ours? ------------------------------
    // Either it says so (qvge:writer, every export since marks were added), or it
    // carries the bulk of the built-in key block, which every export of ours has
    // always written in full. Deliberately not keyed on xmlns:qvge: that URI names
    // the QVGE format, so a genuine QVGE file may declare it too.
    const declaredOurs = graphEl?.getAttributeNS(QVGE_NS, 'writer') === 'graph-editor-pro';
    // A foreign file can reuse our key ids for unrelated attributes; what it
    // cannot do by accident is pair each id with the attr.name we pair it with.
    const ourKeys = new Set(GRAPHML_BUILTIN_KEYS.map(([keyId, forWhom, attrName]) =>
      `${keyId}|${forWhom}|${String(attrName).toLowerCase()}`));
    const pairOf = (keyId: string, forWhom: string, attrName: string) =>
      `${keyId}|${forWhom}|${attrName.toLowerCase()}`;
    const isOurKey = (keyId: string, forWhom: string, attrName: string) =>
      ourKeys.has(pairOf(keyId, forWhom, attrName));
    // A document written by an earlier build is still ours, but its key block is
    // a subset of the current one — this PR only ever adds keys (main wrote 41, we
    // write 43), so requiring the current count rejected every older export. The
    // bulk of the block is the signal: we always write all of it, a foreign file
    // lists only the handful it uses.
    const matchedBuiltins = keyEls.filter(k =>
      isOurKey(k.getAttribute('id') || '', k.getAttribute('for') || 'all', String(k.getAttribute('attr.name') || ''))
    ).length;
    const documentIsOurs = declaredOurs || matchedBuiltins >= GRAPHML_BUILTIN_KEYS.length / 2;
    // The spelling a canonical key uses for a field on a scope. Read once, so the
    // shadowing rule below cannot drift from the classification.
    const canonicalSpelling = new Map<string, string>();
    for(const k of keyEls){
      const forWhom = k.getAttribute('for') || 'all';
      const rawName = String(k.getAttribute('attr.name') || '');
      if(!isOurKey(k.getAttribute('id') || '', forWhom, rawName)) continue;
      const slot = `${forWhom}|${rawName.toLowerCase()}`;
      if(!canonicalSpelling.has(slot)) canonicalSpelling.set(slot, rawName);
    }
    const appliesTo = (forWhom: string): readonly KeyScope[] =>
      (forWhom === 'all' ? KEY_SCOPES : KEY_SCOPES.filter(s => s === forWhom)) as readonly KeyScope[];

    // Which key ids carry a <data> on each scope — computed up
    // front because the classification decides per declaration which scopes
    // become definitions. A mixed-role declaration (built-in on one scope,
    // this user's property on another) only defines the scopes that actually
    // hold a value or a default; anything else would be a phantom definition.
    // Presence, not truthiness: an explicit blank <data>/> is a stated value,
    // exactly as it is for element <data> everywhere else — a mixed-role key
    // whose only evidence is a blank graph-level <data> is still a graph-scoped
    // property, and skipping it silently discarded the user's blank string.
    const dataKeyIdsByScope: Record<KeyScope, Set<string>> = { graph: new Set(), node: new Set(), edge: new Set() };
    for(const d of Array.from(doc.querySelectorAll('data'))){
      const parentTag = ((d as Element).parentElement?.tagName || '').toLowerCase();
      const dataScope = parentTag === 'graph' ? 'graph' : parentTag === 'node' ? 'node' : parentTag === 'edge' ? 'edge' : null;
      const keyId = d.getAttribute('key') || '';
      if(dataScope && keyId) dataKeyIdsByScope[dataScope].add(keyId);
    }
    // -- Classification --------------------------------------------------------
    const keyInfos: KeyInfo[] = keyEls.map(k => {
      const keyId = k.getAttribute('id') || '';
      const rawName = String(k.getAttribute('attr.name') || '') || keyId;
      const name = rawName.toLowerCase();
      const forWhom = k.getAttribute('for') || 'all';
      const type = String(k.getAttribute('attr.type') || 'string').toLowerCase();
      const type2 = graphmlTypes.includes(type) ? type : 'string';
      // Read by namespace URI, not by the literal prefix: a document re-serialised
      // by another tool may bind a different prefix to the same URI.
      const marked = k.getAttributeNS(QVGE_NS, 'kind') === QVGE_CUSTOM_MARKER;
      const recordedId = k.getAttributeNS(QVGE_NS, 'id') || '';
      // The prefix is a *legacy* way of naming a definition, used by the build
      // before marks existed. A marked key's id is literal even when it starts
      // with those characters, which keeps an external `qvge.custom.score`
      // distinct from a definition genuinely called `score`.
      const prefixed = !marked && documentIsOurs && keyId.startsWith(CUSTOM_KEY_PREFIX) && keyId.length > CUSTOM_KEY_PREFIX.length;
      // Membership in the key block is decided by id alone: every export of ours
      // has written definitions under the user's own id, never under one of our
      // key ids, so an id we reserve can only be built-in.
      const isDefinition = marked || prefixed ? true
        : documentIsOurs ? !GRAPHML_BUILTIN_KEY_IDS.has(keyId)
        : !isBuiltinGraphmlKey(name, forWhom);

      const roles: Partial<Record<KeyScope, KeyRole>> = {};
      for(const dataScope of appliesTo(forWhom)){
        if(isDefinition){ roles[dataScope] = 'definition'; continue; }
        if(!name){ roles[dataScope] = 'ignored'; continue; }
        if(isOurKey(keyId, dataScope, rawName)){ roles[dataScope] = 'canonical'; continue; }
        // A name that only collides with a canonical one after case folding must
        // not overwrite it. A differently-spelled alias of the same field
        // (id="k" attr.name="arrow.size") is not a collision: it feeds it.
        const canonical = canonicalSpelling.get(`${dataScope}|${name}`);
        if(canonical !== undefined && canonical !== rawName){ roles[dataScope] = 'shadowed'; continue; }
        if(isBuiltinGraphmlKey(name, dataScope)){ roles[dataScope] = 'alias'; continue; }
        // Nothing here reads it on this scope, and the document is not ours: the
        // key belongs to the user.
        roles[dataScope] = 'definition';
      }
      // The definition decision is per scope, never per declaration: a key can
      // be this user's property on one scope and a built-in field on another.
      // A for="all" key named `label` feeds the node and edge label fields, yet
      // the graph has no such field — suppressing the definition because the
      // key feeds built-ins elsewhere silently dropped its graph-level value
      // while the import reported success. Each scope whose role is
      // 'definition' contributes one; scopes feeding a built-in stay built-ins.
      const definitionHere = appliesTo(forWhom).some(dataScope => roles[dataScope] === 'definition');
      const definitionId = prefixed ? keyId.slice(CUSTOM_KEY_PREFIX.length)
        : (marked && recordedId ? recordedId : keyId);
      // One wire format, one decoder: our exported token/escaped-literal
      // spellings round-trip; raw marker-shaped input may not mint a token.
      const origin = originFromForeign(k.getAttributeNS(QVGE_NS, 'origin') || '');
      return {keyId, rawName, forWhom, roles, definitionId, isDefinition: definitionHere, eager: isDefinition, type: type2, origin};
    });

    // -- Derived views: the only things the readers touch -----------------------
    // Field name each (key, scope) supplies, or '' when it supplies none. Present
    // but empty means "declared, and deliberately not a built-in field" — the data
    // map must not fall back to the raw key id (`||` used to defeat this).
    const fieldFor: Record<string, string> = {};
    // Precedence per (key, scope): canonical outranks alias. Used by the <data>
    // reader and the <default> reader alike so the two cannot disagree.
    const fieldRank: Record<string, number> = {};
    for(let index = 0; index < keyInfos.length; index++){
      const info = keyInfos[index];
      const name = info.rawName.toLowerCase();
      for(const dataScope of appliesTo(info.forWhom)){
        const role = info.roles[dataScope];
        fieldFor[`${info.keyId}|${dataScope}`] = (role === 'canonical' || role === 'alias') ? name : '';
        // Precedence has three levels, because two of them genuinely differ:
        //   0 the model's own key, written by our exporter;
        //   1 the model's own *spelling* under someone else's key id;
        //   2 any other alias of the field.
        // Without the middle level `color` and `fillcolor` under foreign ids tie,
        // and the later declaration wins on document order alone — which is how a
        // fillcolor default came to override a color default.
        const entry = (role === 'canonical' || role === 'alias') ? fieldForName(dataScope, name) : undefined;
        fieldRank[`${info.keyId}|${dataScope}`] =
          role === 'canonical' ? 0
          : entry && entry.name.toLowerCase() === name ? 1
          : 2;
      }
      if(info.isDefinition && info.keyId){
        // One declaration defines on every scope its key declares AND reads
        // as the user's property — a mixed-role for="all" key (a foreign
        // `label` key) defines only the scopes that are not built-in; the
        // scopes feeding built-ins stay built-ins. A declaration that
        // defines on every scope collapses to ONE 'all' definition (see
        // below) so GraphML's for="all" round-trips 1:1. Definitions cannot
        // share an id (the load path and the delete semantics key on id
        // alone), so the widest scope in KEY_SCOPES order claims the bare id
        // first and the rest mint afresh; the attr.name is recorded on each
        // so a re-import resolves back to them.
        const defEl = keyEls[index].querySelector('default');
        // Presence, not truthiness — the same rule as <data> everywhere else:
        // a blank <default>/> is a stated value (an empty string), not an
        // absent one; treating it as absent silently dropped the declared
        // empty-string default and, for a mixed-role key, the whole scope's
        // definition. Verbatim: a custom default is user data
        // (' padded ' is not 'padded').
        const defVal = defEl ? (defEl.textContent ?? '') : '';
        const hasDefault = !!defEl;
        const defaultValue = hasDefault ? coerceCustomValue(defVal, info.type) : undefined;
        // A declared foreign or stamped key always defines (it declares a
        // property, values or not). A mixed-role key defines only the scopes
        // that carry a value or a default — anything else would be a phantom
        // definition in the Data tab.
        const scopesForDef = KEY_SCOPES.filter(s => {
          if(info.roles[s] !== 'definition') return false;
          if(info.eager) return true;
          return hasDefault || dataKeyIdsByScope[s].has(info.keyId);
        });
        if(scopesForDef.length){
          // Claim the id once per DECLARATION in this file, not per scope: one
          // key's expansion writes the same definitionId for every scope that
          // defines on purpose — the definition merge below (capCustomDefinitions)
          // disambiguates the scopes deterministically (graph keeps the bare id,
          // then node, then edge mint afresh) and remaps the values to the
          // minted ids. A second, different declaration claiming the same id
          // mints afresh here instead of silently overwriting the first.
          let defId = info.definitionId;
          if(resolvedDefIds.has(defId)){
            const taken = new Set(fileKeyIds);
            for(const attribute of customAttributes) taken.add(attribute.id);
            for(const claimed of resolvedDefIds) taken.add(claimed);
            defId = uniqueCustomAttributeId(defId, taken);
          }
          resolvedDefIds.add(defId);
          // A for="all" declaration whose definition applies on every scope
          // mints ONE 'all' definition — GraphML's scope is preserved 1:1,
          // the cap slot is spent once, and values keyed by id still land
          // per scope. A declaration that defines only on some scopes (a
          // mixed-role key, e.g. a foreign `label`) keeps the per-scope
          // definitions: an 'all' definition would surface a custom editor
          // for a name that is built-in on the other scopes.
          const originProp = info.origin ? { origin: info.origin } : {};
          if(info.forWhom === 'all' && scopesForDef.length === KEY_SCOPES.length){
            customAttributes.push({id: defId, scope: 'all', type: info.type, name: info.rawName, ...originProp} as GraphState['customAttributes'][number]);
            defBindings.push({id: defId, scope: 'all', type: info.type, keyId: info.keyId, defaultValue});
            continue;
          }
          for(const defScope of scopesForDef){
            // Always record the attr.name as provenance — the import merge needs
            // it to recognise a re-created definition across imports. The load
            // path strips a name that equals the id again, so stored documents
            // stay clean.
            customAttributes.push({id: defId, scope: defScope, type: info.type, name: info.rawName, ...originProp} as GraphState['customAttributes'][number]);
            defBindings.push({id: defId, scope: defScope, type: info.type, keyId: info.keyId, defaultValue});
          }
        }
      }
    }
    // <default> values resolve through fieldFor — the same mapping the data values
    // use — so the two readers cannot disagree about what a key means. Collecting
    // them into a bucket keyed by `for` instead meant a key for "all" wrote to a
    // scope nobody reads, and every role reached the map, so a shadowed spelling
    // (declared later, or not) could replace a canonical default. A definition's
    // default never lands here either, which is what stops a custom `shape` from
    // changing the node default for the whole document.
    // Defaults, keyed by *field* rather than by the attr.name that carried them.
    // Two declarations naming the same field — `color` and its alias `fillcolor` —
    // must compete for one slot, or the second one silently wins on document
    // order alone. Resolving the name to a field first is what makes precedence
    // meaningful; comparing raw names made them look like different properties.
    const keyDefaultsByFor: Record<string, AnyRecord> = { graph: {}, node: {}, edge: {} };
    const defaultStrength: Record<string, Record<string, number>> = { graph: {}, node: {}, edge: {} };
    for(const dataScope of KEY_SCOPES){
      for(let index = 0; index < keyInfos.length; index++){
        const info = keyInfos[index];
        if(!appliesTo(info.forWhom).includes(dataScope)) continue;
        const defEl = keyEls[index].querySelector('default');
        if(!defEl) continue;
        // Which field does this declaration feed here? The same mapping the
        // <data> reader uses, so a name that binds a value also binds a default.
        const name = fieldFor[`${info.keyId}|${dataScope}`];
        if(!name) continue;
        const entry = fieldForName(dataScope, name);
        if(!entry) continue;
        // One precedence scale, shared with the <data> reader — a second copy is
        // how a `fillcolor` default came to outrank a `color` one.
        const strength = fieldRank[`${info.keyId}|${dataScope}`];
        if(strength === undefined) continue;
        const held = defaultStrength[dataScope][entry.field];
        // A weaker declaration never displaces a stronger one; among equals the
        // later <key> wins, as it would for data values.
        if(held !== undefined && held < strength) continue;
        // Keep the spelling that carried the value: a font default carries its
        // own size, and the parser needs the text as written.
        keyDefaultsByFor[dataScope][entry.field] = defEl.textContent.trim();
        defaultStrength[dataScope][entry.field] = strength;
      }
    }

    const graph = doc.querySelector('graph');
    const edgeDefaultAttr = graph?.getAttribute('edgedefault') || 'directed';
    const defaultDirected = parseDirection(edgeDefaultAttr);
    // Parse graph-level <data> (may override key defaults)
    const graphData = graphmlDataMap(graph || doc, fieldFor, 'graph', fieldRank);
    // Graph-scoped custom values: bound through the raw key id, like every
    // other scope, so a re-created definition still collects its values.
    const graphDataById = graphmlDataMapById(graph || doc);
    const graphCustom: AnyRecord = Object.create(null);
    for(const def of defBindings){
      if(def.scope !== 'graph' && def.scope !== 'all') continue;
      // Presence, not truthiness: an explicitly empty (or whitespace) <data>
      // is a stated value that suppresses the declared <default>.
      if(Object.prototype.hasOwnProperty.call(graphDataById, def.keyId)) graphCustom[def.id] = coerceCustomValue(graphDataById[def.keyId], def.type);
      else if(def.defaultValue !== undefined){ graphCustom[def.id] = def.defaultValue; }
    }
    const graphKeyDefs = keyDefaultsByFor.graph || {};

    // Build settings from QVGE key defaults + graph data
    const settings: AnyRecord = {};
    const gd: AnyRecord = {};
    // labels.policy — from graph data first, then key default
    const lpRaw = graphData.labelsPolicy ?? graphKeyDefs.labelsPolicy;
    if(lpRaw != null){
      const p = parseLabelsPolicy(lpRaw);
      if(p) gd.labelsPolicy = p;
    }
    // Edge weight visualization settings
    const ewmRaw = graphData.edgeWeightMode ?? graphKeyDefs.edgeWeightMode;
    if(ewmRaw != null && ['none','number','color','width'].includes(String(ewmRaw))) gd.edgeWeightMode = String(ewmRaw);
    const ewMinRaw = graphData.edgeWeightMin ?? graphKeyDefs.edgeWeightMin;
    if(ewMinRaw != null && ewMinRaw !== '') gd.edgeWeightMin = Number(ewMinRaw);
    const ewMaxRaw = graphData.edgeWeightMax ?? graphKeyDefs.edgeWeightMax;
    if(ewMaxRaw != null && ewMaxRaw !== '') gd.edgeWeightMax = Number(ewMaxRaw);
    const ewCorrRaw = graphData.edgeWeightCorr ?? graphKeyDefs.edgeWeightCorr;
    if(ewCorrRaw != null && ['linear','log','exp','sqrt'].includes(String(ewCorrRaw))) gd.edgeWeightCorr = String(ewCorrRaw);
    const ewWMinRaw = graphData.edgeWidthMin ?? graphKeyDefs.edgeWidthMin;
    if(ewWMinRaw != null && ewWMinRaw !== '') gd.edgeWidthMin = Number(ewWMinRaw);
    const ewWMaxRaw = graphData.edgeWidthMax ?? graphKeyDefs.edgeWidthMax;
    if(ewWMaxRaw != null && ewWMaxRaw !== '') gd.edgeWidthMax = Number(ewWMaxRaw);
    const ewCLowRaw = graphData.edgeWeightColorLow ?? graphKeyDefs.edgeWeightColorLow;
    if(ewCLowRaw != null){ const c = parseColor(ewCLowRaw); if(c) gd.edgeWeightColorLow = c; }
    const ewCHighRaw = graphData.edgeWeightColorHigh ?? graphKeyDefs.edgeWeightColorHigh;
    if(ewCHighRaw != null){ const c = parseColor(ewCHighRaw); if(c) gd.edgeWeightColorHigh = c; }
    if(Object.keys(gd).length) settings.graphDefaults = gd;
    // Canvas bg and grid colors — from graph data first, then key defaults
    const cbRaw = graphData.canvasBgColor ?? graphKeyDefs.canvasBgColor;
    if(cbRaw != null) settings.canvasBgColor = String(cbRaw);
    const gmRaw = graphData.gridMinorColor ?? graphKeyDefs.gridMinorColor;
    if(gmRaw != null) settings.gridMinorColor = String(gmRaw);
    const gjRaw = graphData.gridMajorColor ?? graphKeyDefs.gridMajorColor;
    if(gjRaw != null) settings.gridMajorColor = String(gjRaw);
    const gmaRaw = graphData.gridMinorAlpha ?? graphKeyDefs.gridMinorAlpha;
    if(gmaRaw != null) settings.gridMinorAlpha = parseFloat(gmaRaw);
    const gjaRaw = graphData.gridMajorAlpha ?? graphKeyDefs.gridMajorAlpha;
    if(gjaRaw != null) settings.gridMajorAlpha = parseFloat(gjaRaw);

    // ---- Applying declared defaults -------------------------------------------------
    //
    // A <default> is what an element's *unset* property resolves to. Resolving it
    // needs two things this module knows and nothing else does: which field the
    // key feeds (fieldFor, above) and how to parse a value for that field. Every
    // gap between the reader and the field table has been a silent data loss —
    // an edge `label.size` default that no branch read, an edge style default
    // looked up under `stroke.style` while the exporter writes `style`. So the
    // binding is declared once, here, per field; nothing below re-derives it.
    //
    // `coerce` returns undefined when the value is unusable, which leaves the
    // field unset rather than inventing a value.
    interface FieldBinding {
      /** Defaults key this binding fills in (settings.nodeDefaults / .edgeDefaults). */
      target: string;
      coerce: (raw: string) => unknown;
    }
    // Default bindings, derived from the field model: a default is simply the
    // same field, parsed the same way. Nothing here lists fields by hand any
    // more, which is what let `fillcolor` and `edgecolor` work as <data> and not
    // as <default>.
    const FIELD_BINDINGS: Record<string, FieldBinding> = {};
    for(const [scope, model] of Object.entries(FIELDS_BY_SCOPE)){
      for(const entry of model){
        const parser = FIELD_PARSERS[entry.field];
        if(!parser) continue; // label/id/order/x/y are handled where elements are built
        // A key's attr.name maps to a field through the model, aliases included.
        FIELD_BINDINGS[`${scope}|${entry.name.toLowerCase()}`] = {target: entry.field, coerce: parser};
        for(const alias of entry.aliases || []){
          FIELD_BINDINGS[`${scope}|${alias.toLowerCase()}`] = {target: entry.field, coerce: parser};
        }
      }
    }
    // Font names carry a size with them ("Inter,12"), so they are handled once
    // for both scopes rather than duplicated per field table.
    // Fonts carry their own size, so they get one extra step beyond the plain
    // bindings — but only one, and it keys off the *field*, so every alias the
    // model declares for it (`label.font`, `labelfont`) arrives here already
    // resolved. Reading a literal attr.name here is what dropped labelfont.
    const applyFonts = (defs: AnyRecord, out: AnyRecord, fallbackSize: number) => {
      const raw = defs.labelFont;
      if(!raw) return;
      const f = parseQvgeFont(raw);
      if(!f) return;
      out.labelFont = f.family;
      if(f.size != null) out.labelSize = clamp(finite(f.size, fallbackSize), 4, 72);
    };
    const applyBindings = (defs: AnyRecord, scope: string, fallbackFontSize: number) => {
      const out: AnyRecord = {};
      for(const [field, raw] of Object.entries(defs)){
        if(raw == null) continue;
        const binding = FIELD_BINDINGS[`${scope}|${String(field).toLowerCase()}`];
        if(!binding) continue;
        const value = binding.coerce(String(raw));
        if(value !== undefined) out[binding.target] = value;
      }
      applyFonts(defs, out, fallbackFontSize);
      return out;
    };

    // Node and edge defaults, applied from the declared bindings above.
    const nodeKeyDefs = keyDefaultsByFor.node || {};
    const nd = applyBindings(nodeKeyDefs, 'node', 13);
    if(Object.keys(nd).length) settings.nodeDefaults = nd;

    const edgeKeyDefs = keyDefaultsByFor.edge || {};
    const ed = applyBindings(edgeKeyDefs, 'edge', 12);
    if(Object.keys(ed).length) settings.edgeDefaults = ed;

    // Store the edge direction default if present
    let edgeDirectionDefault;
    if(edgeKeyDefs.direction) edgeDirectionDefault = parseDirection(edgeKeyDefs.direction);

    const nodes: GraphNode[] = [], idMap = new Map<string, string>();
    doc.querySelectorAll('node').forEach((el,i) => {
      const raw = el.getAttribute('id') || ('n' + (i+1)), id = safeId(raw, 'n'), d = graphmlDataMap(el, fieldFor, 'node', fieldRank), dById = graphmlDataMapById(el);
      // QVGE: nodes are unlabeled by default. Only use label data if present.
      // A <default> is what an *unset* label resolves to. "Unset" means the
      // element carries no label data at all — an explicit empty
      // <data key="l"/> is a stated value and must survive as an empty label,
      // or the file's deliberate blank is replaced by a default it overrode.
      // Hence presence (`in`), not truthiness.
      const rawLabel = rawField(d, 'node', 'label');
      const label = String(rawLabel !== undefined ? rawLabel : (rawField(keyDefaultsByFor.node, 'node', 'label') ?? ''));
      const geom = el.querySelector('Geometry, geometry');
      let x = finite(rawField(d, 'node', 'x'), 0), y = finite(rawField(d, 'node', 'y'), 0);
      if(geom){ x = finite(geom.getAttribute('x'), x); y = finite(geom.getAttribute('y'), y); }
      const node: GraphNode = {
        id, label, x, y,
        // '' means unset: rendering falls back to the type style or the defaults.
        shape: (FIELD_PARSERS.shape(rawField(d, 'node', 'shape') ?? '') as string) || '',
        color: (FIELD_PARSERS.color(rawField(d, 'node', 'color') ?? '') as string) || '',
        // `type` is element data like the label, so it takes its declared default
        // the same way — and must, because the exporter writes the type from the
        // element, so an unresolved default would vanish on export.
        type: String(rawField(d, 'node', 'type') ?? keyDefaultsByFor.node.type ?? '')
      };
      // Every remaining field, by the model: one loop, aliases included, so a
      // field cannot be forgotten the way `labelposition` was.
      for(const entry of NODE_FIELDS_MODEL){
        if(['label', 'id', 'order', 'x', 'y', 'type', 'shape', 'color'].includes(entry.field)) continue;
        const rawValue = rawField(d, 'node', entry.field);
        if(rawValue === undefined || rawValue === null) continue;
        const parsed = FIELD_PARSERS[entry.field]?.(String(rawValue));
        if(parsed !== undefined) (node as AnyRecord)[entry.field] = parsed;
      }
      const nlf = rawField(d, 'node', 'labelFont');
      if(nlf){ const f = parseQvgeFont(nlf); if(f){ node.labelFont = f.family; if(f.size) node.labelSize = f.size; } }
      const nodeCustom: AnyRecord = Object.create(null);
      for(const def of defBindings){
        if(def.scope !== 'node' && def.scope !== 'all') continue;
        // Presence, not truthiness: an explicitly empty (or whitespace) <data>
        // is a stated value that suppresses the declared <default>.
        if(Object.prototype.hasOwnProperty.call(dById, def.keyId)) nodeCustom[def.id] = coerceCustomValue(dById[def.keyId], def.type);
        else if(def.defaultValue !== undefined){ nodeCustom[def.id] = def.defaultValue; }
      }
      if(Object.keys(nodeCustom).length) node.custom = nodeCustom;
      nodes.push(node);
      idMap.set(raw, id);
    });
    const edges: GraphEdge[] = [];
    doc.querySelectorAll('edge').forEach((el,i) => {
      const from = idMap.get(el.getAttribute('source')), to = idMap.get(el.getAttribute('target')); if(!from || !to) return;
      const d = graphmlDataMap(el, fieldFor, 'edge', fieldRank), dById = graphmlDataMapById(el);
      const directedAttr = el.getAttribute('directed');
      // QVGE: edge direction can come from data "direction" field or the XML attribute
      let dirStr = directedAttr == null ? defaultDirected : parseDirection(directedAttr);
      if(d.direction != null) dirStr = parseDirection(d.direction);
      else if(directedAttr == null && edgeDirectionDefault != null) dirStr = edgeDirectionDefault;
      const edge: GraphEdge = {
        id: safeId(el.getAttribute('id') || ('e' + (i+1)), 'e'), from, to,
        // An edge with no weight of its own takes the document's declared default.
        // Every other visual property resolves through edgeVisual/edgeDefaults at
        // render time, but weight is read directly by the algorithms and the
        // weight display, so it has to be materialised here — this is the only
        // point where the file's declared defaults are still known.
        // Consult the *resolved* defaults, not the raw key names: `value` is an
        // accepted alias for weight, and only the binding table knows that. Reading
        // edgeKeyDefs.weight here would miss a <key attr.name="value"> default.
        // `ed` is the resolved edge defaults, so aliases are already folded in.
        weight: String(rawField(d, 'edge', 'weight') ?? ed.weight ?? ''),
        // Same presence rule as the node label above.
        label: String(rawField(d, 'edge', 'label') ?? rawField(keyDefaultsByFor.edge, 'edge', 'label') ?? ''),
        directed: dirStr !== 'undirected' as any,
        direction: dirStr as any,
        type: String(rawField(d, 'edge', 'type') ?? keyDefaultsByFor.edge.type ?? '')
      };
      // Every remaining edge field, by the model — the same loop as the node
      // reader, so neither scope can quietly omit a field.
      for(const entry of EDGE_FIELDS_MODEL){
        if(['weight', 'label', 'type', 'directed', 'direction'].includes(entry.field)) continue;
        const rawValue = rawField(d, 'edge', entry.field);
        if(rawValue === undefined || rawValue === null) continue;
        const parsed = FIELD_PARSERS[entry.field]?.(String(rawValue));
        if(parsed !== undefined) (edge as AnyRecord)[entry.field] = parsed;
      }
      const elf = rawField(d, 'edge', 'labelFont');
      if(elf){ const f = parseQvgeFont(elf); if(f){ edge.labelFont = f.family; if(f.size) edge.labelSize = f.size; } }
      const edgeCustom: AnyRecord = Object.create(null);
      for(const def of defBindings){
        if(def.scope !== 'edge' && def.scope !== 'all') continue;
        // Presence, not truthiness: an explicitly empty (or whitespace) <data>
        // is a stated value that suppresses the declared <default>.
        if(Object.prototype.hasOwnProperty.call(dById, def.keyId)) edgeCustom[def.id] = coerceCustomValue(dById[def.keyId], def.type);
        else if(def.defaultValue !== undefined){ edgeCustom[def.id] = def.defaultValue; }
      }
      if(Object.keys(edgeCustom).length) edge.custom = edgeCustom;
      edges.push(edge);
    });
    if(nodes.every(n => n.x === 0 && n.y === 0) && nodes.length > 1){ const r=Math.max(120,nodes.length*24); nodes.forEach((n,i)=>{const a=-Math.PI/2+i*2*Math.PI/nodes.length; n.x=Math.cos(a)*r; n.y=Math.sin(a)*r;}); }
    if(!graph) return null; // a GraphML file without a <graph> is not a document
    // Zero nodes with any raw <edge> element means every edge dangles (there
    // is no node to reference) — importing would silently discard all of
    // them and wipe the document. Our exports can never produce this shape.
    if(!nodes.length && doc.querySelectorAll('edge').length > 0) return null;
    // Otherwise a zero-node <graph> — bare or carrying graph-scoped defaults /
    // <key> definitions — is a valid empty document and round-trips.
    // QVGE behavior: leave visual properties UNSET when not present in the file.
    // Rendering falls back to graph defaults via nodeVisual()/edgeVisual(), so
    // changing defaults later affects all nodes with unset properties.
    return {title:'imported-graphml', nodes, edges, customAttributes, graphCustom, settings};
  }
  // Auto-detection is resolved BEFORE the replace confirmation, so the dialog
  // can name the operation the chosen format actually performs. An explicit
  // per-format Import button skips this heuristic: pressing "Import Nodes CSV"
  // means nodes, whatever the file is called, and the readers validate columns.
  function csvKindFrom(name: string, text: string): string {
    if(name.includes('edge')) return 'edges-csv';
    if(name.includes('matrix')) return 'matrix-csv';
    if(name.includes('node')) return 'nodes-csv';
    const firstLine = text.split('\n')[0].toLowerCase();
    if(firstLine.includes('source_id') || firstLine.includes('from')) return 'edges-csv';
    if(firstLine.startsWith('id,') || firstLine.includes('label') && !firstLine.includes('source')) return 'nodes-csv';
    return 'matrix-csv';
  }
  // Partial CSV imports do not replace the whole graph: Edges/Matrix CSV keep
  // the nodes, Nodes CSV drops the old edges. The generic whole-graph wording
  // used to claim otherwise for every format.
  function importReplacementMessage(format: string, matrixMode: MatrixImportMode, csvInfo: CsvAppendixInfo): string {
    // A complete appendix replaces the whole graph; a subset patches only the
    // named parts; no appendix is a legacy/foreign partial CSV.
    if(csvInfo.state === 'complete') return I18N.t('replace_with_full_csv');
    if(csvInfo.state === 'partial') return I18N.t('apply_csv_sections', {sections: csvSectionLabels(csvInfo.names)});
    if(csvInfo.state === 'invalid') return csvDamageMessage(csvInfo.damage, csvInfo.section);
    if(format === 'edges-csv') return I18N.t('replace_edges_with_import');
    if(format === 'matrix-csv') return I18N.t('replace_edges_with_matrix', {mode: matrixModeLabel(matrixMode)});
    if(format === 'nodes-csv') return I18N.t('replace_nodes_with_import');
    return I18N.t('replace_with_import');
  }
  function importFile(file, forcedFormat='auto'){
    if(!file) return;
    if(file.size > MAX_CSV_IMPORT_BYTES){
      toast(I18N.t('import_too_large', {mb: Math.round(MAX_CSV_IMPORT_BYTES / 1024 / 1024)}));
      return;
    }
    const reader = new FileReader();
    const fileName = file.name || I18N.t('file_unnamed');
    // FileReader.onload alone left a read failure (moved/deleted/locked file,
    // permission error) or an abort completely silent: no toast, no dialog,
    // and the user could not tell whether the import had run. Report each
    // terminal state once, with something the user can do about it.
    let readSettled = false;
    const reportReadProblem = (message: string) => {
      if(readSettled) return;
      readSettled = true;
      toast(message);
    };
    reader.onerror = () => {
      const detail = reader.error?.message || I18N.t('file_read_unknown');
      reportReadProblem(I18N.t('file_read_failed', {name: fileName, msg: detail}));
    };
    reader.onabort = () => reportReadProblem(I18N.t('file_read_aborted', {name: fileName}));
    reader.onload = async () => {
      readSettled = true;
      try{
        const text = String(reader.result || '');
        const name = (file.name || '').toLowerCase();
        let format: string = forcedFormat !== 'auto' ? forcedFormat : name.endsWith('.dot') || name.endsWith('.gv') ? 'dot' : name.endsWith('.graphml') || name.endsWith('.xml') ? 'graphml' : name.endsWith('.csv') ? 'csv' : 'json';
        if(format === 'csv') format = csvKindFrom(name, text);
        // The per-format ceiling only applies once the kind is known; a CSV that
        // arrives named `.txt` is still read as CSV and gets CSV's allowance.
        assertImportTextSize(text, format);
        const append = $('#optImportAppend')?.checked;
        const matrixMode = matrixImportMode();
        const csvInfo = csvAppendixInfo(text);
        // A partial appendix replaces selected parts even when Append is on:
        // ask before patching, rather than silently ignoring that checkbox.
        const needsConfirm = !append || csvInfo.state === 'partial' || csvInfo.state === 'invalid';
        if(needsConfirm && (state.nodes.length || state.edges.length)
          && !await uiConfirm(importReplacementMessage(format, matrixMode, csvInfo), {danger: true, confirmLabel: I18N.t('import_btn')})) return;
        if(format === 'edges-csv') importEdgesCsv(text, append);
        else if(format === 'matrix-csv') importMatrixCsv(text, append, matrixMode);
        else if(format === 'nodes-csv') importNodesCsv(text, append);
        else if(format === 'dot') importGraphData(parseDot(text, { units: dotUnitsChoice() }), 'DOT', append);
        else if(format === 'graphml') importGraphData(parseGraphml(text), 'GraphML', append);
        else { importGraphData(decodeForeignGraphJson(JSON.parse(text)), 'JSON', append); }
      } catch(err){ toast(I18N.t('could_not_import', {msg: err.message})); }
    };
    try { reader.readAsText(file); }
    catch(err){
      reportReadProblem(I18N.t('file_read_failed', {name: fileName, msg: err.message || I18N.t('file_read_unknown')}));
    }
  }
