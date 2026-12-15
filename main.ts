// Fastest Nested JSON Flattener to Dotted CSV.
//
// Strategy: one JSON.parse, then a single walk over the parsed rows.
// Distinct key paths are interned in a path tree (each node caches its
// children by key and, once it is seen as a leaf, its column id), so the
// per-field work is one dictionary lookup instead of building dotted
// strings for every field. Column ids are interned by full dotted path,
// so a dotted key ("a.b") and the nested path a.b share one column, and
// a key that holds an object in one row and a leaf in another gets both
// children and a column. Each row is kept as flat [columnId, cell, ...]
// pairs with cells CSV-escaped once, when first seen. After all rows are
// seen the column names are sorted in JavaScript's default string order
// (UTF-16 code units), each row is materialised into a reusable dense
// array and joined natively, and the output is written in pieces so the
// whole table is never copied into one string.
import { readdirSync, readFileSync, openSync, writeSync, closeSync } from 'node:fs';

const inDir = process.env.MAKEFUN_INPUT_DIR || '/input';
const outDir = process.env.MAKEFUN_OUTPUT_DIR || '/output';
const name = readdirSync(inDir)[0];
const rows = JSON.parse(readFileSync(inDir + '/' + name, 'utf8'));

// Quote exactly when a field holds a comma, a double quote, LF or CR;
// double any inner quotes. Nothing else is ever quoted.
const SPECIAL = /[",\r\n]/;
function esc(s) {
  if (!SPECIAL.test(s)) return s;
  return s.indexOf('"') < 0 ? '"' + s + '"' : '"' + s.replaceAll('"', '""') + '"';
}

const colNames = [];
const colByPath = Object.create(null);

function makeNode(path) {
  return { path, col: -1, kids: Object.create(null) };
}
const root = makeNode('');

function leafCol(node) {
  let id = node.col;
  if (id < 0) {
    id = colByPath[node.path];
    if (id === undefined) {
      id = colNames.length;
      colByPath[node.path] = id;
      colNames.push(node.path);
    }
    node.col = id;
  }
  return id;
}

function walk(obj, node, pairs) {
  const kids = node.kids;
  for (const k in obj) {
    const v = obj[k];
    let child = kids[k];
    if (child === undefined) {
      child = makeNode(node.path === '' ? k : node.path + '.' + k);
      kids[k] = child;
    }
    const t = typeof v;
    if (t === 'string') {
      pairs.push(leafCol(child), esc(v));
    } else if (t === 'object') {
      if (v === null) pairs.push(leafCol(child), '');
      else if (Array.isArray(v)) pairs.push(leafCol(child), esc(JSON.stringify(v)));
      else walk(v, child, pairs); // nested plain object ({} adds nothing)
    } else {
      // number or boolean: String() gives the JSON.stringify form.
      pairs.push(leafCol(child), '' + v);
    }
  }
}

const allPairs = new Array(rows.length);
for (let i = 0; i < rows.length; i++) {
  const pairs = [];
  walk(rows[i], root, pairs);
  allPairs[i] = pairs;
}

const sorted = colNames.slice().sort();
const nCols = sorted.length;
const rank = new Int32Array(nCols);
for (let i = 0; i < nCols; i++) rank[colByPath[sorted[i]]] = i;

const cells = new Array(nCols).fill('');
const fd = openSync(outDir + '/' + name.slice(0, -3) + '.out', 'w');
let out = sorted.map(esc).join(',') + '\n';
for (let i = 0; i < rows.length; i++) {
  const pairs = allPairs[i];
  for (let j = 0; j < pairs.length; j += 2) {
    const r = rank[pairs[j]];
    pairs[j] = r;
    cells[r] = pairs[j + 1];
  }
  out += cells.join(',') + '\n';
  for (let j = 0; j < pairs.length; j += 2) cells[pairs[j]] = '';
  if (out.length > 65536) {
    writeSync(fd, out);
    out = '';
  }
}
if (out) writeSync(fd, out);
closeSync(fd);
