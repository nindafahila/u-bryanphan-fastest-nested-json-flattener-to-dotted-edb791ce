// Fastest Nested JSON Flattener to Dotted CSV (fresh rewrite, 18 Dec 2026)
//
// Reads the single JSON file in /input (or MAKEFUN_INPUT_DIR): an array
// of row objects, nested at most 32 deep, at most 4 MiB.  Writes
// /output/<id>.out (or MAKEFUN_OUTPUT_DIR): a header line of every
// flattened column name (keys joined with ".", a dotted key and the
// same nested path sharing one column) sorted in JavaScript's default
// string order, then one CSV line per row.  Cells: strings as decoded
// text, numbers/booleans as JSON.stringify writes them, arrays as
// compact JSON.stringify text (never flattened), null and missing
// fields as empty cells, empty objects naming no column.  A field is
// quoted exactly when it holds a comma, a double quote, LF or CR, with
// inner quotes doubled; every line ends with one LF; no BOM.  With no
// input file it falls back to stdin/stdout for the public sample.
//
// Speed shape: one native JSON.parse, one recursive walk per row that
// interns each column name to a small integer id in a Map (so
// __proto__/constructor keys are ordinary) and records sparse
// [columnId, cellText] pairs, then a single default sort of the column
// names, a remap to sorted positions, and sparse row assembly that
// fills empty-cell runs with ",".repeat instead of materialising a
// dense array per row.  Node standard library only, deterministic.

import { readFileSync, writeFileSync, readdirSync, mkdirSync, chmodSync } from "node:fs";
import { join } from "node:path";

const NEEDS_QUOTE = /[",\n\r]/;

function csvField(text) {
  return NEEDS_QUOTE.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
}

// Column interning: name -> id, plus the names in first-seen order.
const columnIds = new Map();
const columnNames = [];

function columnId(name) {
  let id = columnIds.get(name);
  if (id === undefined) {
    id = columnNames.length;
    columnIds.set(name, id);
    columnNames.push(name);
  }
  return id;
}

// Flatten one row object into sparse [columnId, cellText] pairs.
// `prefix` is the dotted path so far ("" at the top level).
function flattenRow(obj, prefix, pairs) {
  for (const key of Object.keys(obj)) {
    const value = obj[key];
    const name = prefix === "" ? key : prefix + "." + key;
    if (value !== null && typeof value === "object" && !Array.isArray(value)) {
      // Nested plain object: replaced by its own fields.  An empty
      // object contributes nothing, so it names no column.
      flattenRow(value, name, pairs);
    } else if (value === null) {
      pairs.push(columnId(name), "");
    } else if (typeof value === "string") {
      pairs.push(columnId(name), value);
    } else if (Array.isArray(value)) {
      pairs.push(columnId(name), JSON.stringify(value));
    } else {
      // Number or boolean: String() matches JSON.stringify here
      // (1e+21, 1e-7, 0.000001, -2.5, true, false).
      pairs.push(columnId(name), String(value));
    }
  }
}

function solve(text) {
  const rows = JSON.parse(text);
  const sparseRows = new Array(rows.length);
  for (let i = 0; i < rows.length; i++) {
    const pairs = [];
    flattenRow(rows[i], "", pairs);
    sparseRows[i] = pairs;
  }

  // Header order: JavaScript's default string sort (UTF-16 code
  // units, whole names, dots included) - exactly names.sort().
  const sortedNames = columnNames.slice().sort();
  const width = sortedNames.length;
  // sortedPos[id] = position of that column in the header.
  const sortedPos = new Int32Array(width);
  for (let pos = 0; pos < width; pos++) {
    sortedPos[columnIds.get(sortedNames[pos])] = pos;
  }

  const lines = new Array(rows.length + 1);
  lines[0] = sortedNames.map(csvField).join(",");

  for (let i = 0; i < sparseRows.length; i++) {
    const pairs = sparseRows[i];
    if (width === 0) {
      lines[i + 1] = "";
      continue;
    }
    // Order this row's cells by header position.  Pairs are stored
    // flat as [id, text, id, text, ...]; build [pos, text] entries.
    const cells = [];
    for (let j = 0; j < pairs.length; j += 2) {
      cells.push([sortedPos[pairs[j]], pairs[j + 1]]);
    }
    cells.sort((a, b) => a[0] - b[0]);
    // Assemble sparsely: commas for the gaps, quoted cells inline.
    let line = "";
    let nextPos = 0;
    for (const [pos, cell] of cells) {
      // Commas before this cell: one separator plus one per empty
      // cell skipped (at the line start, only the skipped empties).
      const commas = pos - nextPos + (nextPos > 0 ? 1 : 0);
      if (commas > 0) line += ",".repeat(commas);
      line += csvField(cell);
      nextPos = pos + 1;
    }
    if (nextPos < width) {
      // Trailing empty cells; a row with no cells at all is width-1
      // commas (width empty fields), not width.
      line += ",".repeat(width - nextPos - (nextPos === 0 ? 1 : 0));
    }
    lines[i + 1] = line;
  }
  return lines.join("\n") + "\n";
}

function main() {
  const inDir = process.env.MAKEFUN_INPUT_DIR || "/input";
  const outDir = process.env.MAKEFUN_OUTPUT_DIR || "/output";
  let name = null;
  try {
    for (const entry of readdirSync(inDir).sort()) {
      if (entry.endsWith(".in")) {
        name = entry;
        break;
      }
    }
  } catch {
    name = null;
  }
  if (name === null) {
    process.stdout.write(solve(readFileSync(0, "utf8")));
    return;
  }
  const result = solve(readFileSync(join(inDir, name), "utf8"));
  mkdirSync(outDir, { recursive: true });
  const outPath = join(outDir, name.slice(0, -3) + ".out");
  writeFileSync(outPath, result);
  try {
    chmodSync(outPath, 0o644);
  } catch {
    // Permissions are best-effort; the bytes are what is graded.
  }
}

main();
