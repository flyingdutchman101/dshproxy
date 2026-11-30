#!/usr/bin/env node
// Proves that a change to the Windows app's C# sources only moved code.
//
//   node scripts/check-csharp-moves.js <revision>
//
// Reads app/*.cs (except the generated BuildInfo.cs) at <revision> and in the
// working tree and cuts each file into chunks: every namespace-level type
// whole, except MainForm, whose partial declarations are cut into their
// members. A chunk carries the comment lines directly above it; a comment
// block followed by a blank line is a chunk of its own. Line endings and
// spaces at line ends are normalised, nothing else. The check fails unless
// the two multisets of chunks are equal, every file's using block and
// namespace are the ones of app/DSHProxyApp.cs at <revision> (or the file's
// own, if it existed there), and MainForm keeps its one declaration with the
// base class. Plain Node, no dependency (docs/work/0032-desktop-split/spec.md, R2).
"use strict";

const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const SPLIT_TYPE = "MainForm";
const MAIN_FILE = "DSHProxyApp.cs";
const SKIP_FILES = new Set(["BuildInfo.cs"]);
// Chunks that may appear in or vanish from either side: the head of a further
// partial declaration of MainForm, and separator comments that became file
// headers. Each entry is the chunk's normalised text.
const ALLOWED = [
  "    internal sealed partial class MainForm\n    {",
];

const normalise = (text) => text.replace(/\r\n?/g, "\n").split("\n").map((line) => line.replace(/[ \t]+$/, ""));

// Marks each character as code or not (comment, string and char contents are
// not code for brace counting) and finds the structural characters.
// Handles // and /* */ comments, "..." with backslash escapes, verbatim @"..."
// with "" escapes, and char literals.
function lex(lines) {
  const text = lines.join("\n");
  const events = []; // { ch, offset, line }
  const codeLines = new Set();
  let line = 0;
  let i = 0;
  const mark = () => codeLines.add(line);
  while (i < text.length) {
    const c = text[i];
    const n = text[i + 1];
    if (c === "\n") { line++; i++; continue; }
    if (c === " " || c === "\t") { i++; continue; }
    if (c === "/" && n === "/") { while (i < text.length && text[i] !== "\n") i++; continue; }
    if (c === "/" && n === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) { if (text[i] === "\n") line++; i++; }
      if (i >= text.length) throw new Error(`unterminated comment at line ${line + 1}`);
      i += 2;
      continue;
    }
    mark();
    if (c === "@" && n === "\"") {
      events.push({ ch: c, offset: i, line, other: true });
      i += 2;
      for (;;) {
        if (i >= text.length) throw new Error(`unterminated verbatim string at line ${line + 1}`);
        if (text[i] === "\"" && text[i + 1] === "\"") { i += 2; continue; }
        if (text[i] === "\"") { i++; break; }
        if (text[i] === "\n") { line++; mark(); }
        i++;
      }
      continue;
    }
    if (c === "\"" || c === "'") {
      events.push({ ch: c, offset: i, line, other: true });
      i++;
      for (;;) {
        if (i >= text.length || text[i] === "\n") throw new Error(`unterminated literal at line ${line + 1}`);
        if (text[i] === "\\") { i += 2; continue; }
        if (text[i] === c) { i++; break; }
        i++;
      }
      continue;
    }
    if (c === "{" || c === "}" || c === ";") events.push({ ch: c, offset: i, line });
    else events.push({ ch: c, offset: i, line, other: true });
    i++;
  }
  return { events, codeLines };
}

// Cuts one file into { usings, namespace, chunks, heads }.
function cut(source, name) {
  const lines = normalise(source);
  const { events, codeLines } = lex(lines);
  const chunks = [];
  const heads = [];
  const usings = [];
  let namespace = null;
  const blank = (l) => lines[l].trim() === "";
  const text = (from, to) => lines.slice(from, to + 1).join("\n");
  const add = (list, from, to) => list.push({ text: text(from, to), file: name, line: from + 1 });

  // Index of the first event on or after line l.
  const eventAt = (l) => {
    let lo = 0;
    let hi = events.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (events[mid].line < l) lo = mid + 1; else hi = mid; }
    return lo;
  };

  // Reads items between lines [from, to) at brace depth `depth`, where the
  // container's own braces are not included. Calls onItem(start, end, firstEvent, lastEvent).
  function items(from, to, depth, onItem) {
    let pending = null; // first line of comment lines waiting for an item
    let l = from;
    while (l < to) {
      if (blank(l)) {
        if (pending !== null) { add(chunks, pending, l - 1); pending = null; }
        l++;
        continue;
      }
      if (!codeLines.has(l)) { if (pending === null) pending = l; l++; continue; }
      // An item starts on line l and ends at a ; at this depth, or at a } that
      // brings the depth back here and is not followed by ; , ) or .
      const start = pending === null ? l : pending;
      pending = null;
      let k = eventAt(l);
      const first = k;
      let d = depth;
      let end = -1;
      for (; k < events.length; k++) {
        const ev = events[k];
        if (ev.other) continue;
        if (ev.ch === "{") { d++; continue; }
        if (ev.ch === ";") { if (d === depth) { end = k; break; } continue; }
        d--;
        if (d < depth) throw new Error(`${name}:${ev.line + 1}: unbalanced }`);
        if (d === depth) {
          const next = events[k + 1];
          if (!next || !(next.ch === ";" || next.ch === "," || next.ch === ")" || next.ch === ".")) { end = k; break; }
        }
      }
      if (end < 0) throw new Error(`${name}:${l + 1}: item without an end`);
      const endLine = events[end].line;
      if (endLine >= to) throw new Error(`${name}:${l + 1}: item runs past its container`);
      onItem(start, endLine, first, end);
      l = endLine + 1;
    }
    if (pending !== null) add(chunks, pending, to - 1);
  }

  const typeName = (first, last) => {
    const head = lines.slice(events[first].line, events[last].line + 1).join("\n");
    const m = /\b(?:class|struct|interface|enum)\s+(\w+)/.exec(head.slice(0, head.indexOf("{") < 0 ? undefined : head.indexOf("{")));
    return m ? m[1] : null;
  };

  // The body of a type split into members: the head (through the opening
  // brace) is recorded apart, the members are chunks.
  function split(start, endLine, first, last, depth) {
    let open = first;
    while (events[open].ch !== "{") open++;
    const openLine = events[open].line;
    const closeLine = events[last].line;
    if (lines[openLine].trim() !== "{" && lines[openLine].indexOf("{") !== lines[openLine].length - 1) throw new Error(`${name}:${openLine + 1}: ${SPLIT_TYPE}'s brace is not at a line end`);
    if (lines[closeLine].trim() !== "}") throw new Error(`${name}:${closeLine + 1}: ${SPLIT_TYPE}'s closing brace is not alone on its line`);
    add(heads, start, openLine);
    items(openLine + 1, closeLine, depth, (from, to) => add(chunks, from, to));
  }

  function level(from, to, depth) {
    items(from, to, depth, (start, endLine, first, last) => {
      const line0 = lines[events[first].line].trim();
      const isUsing = depth === 0 && /^using\s/.test(line0) && !/\(/.test(line0);
      const isNamespace = depth === 0 && /^namespace\s/.test(line0);
      // Comments directly above a using or namespace line are a chunk of their own.
      if ((isUsing || isNamespace) && start < events[first].line) add(chunks, start, events[first].line - 1);
      if (isUsing) { usings.push(line0); return; }
      if (isNamespace) {
        if (namespace !== null) throw new Error(`${name}: more than one namespace`);
        namespace = line0;
        let open = first;
        while (events[open].ch !== "{") open++;
        if (lines[events[open].line].trim() !== "{" || lines[events[last].line].trim() !== "}") throw new Error(`${name}: namespace braces are not on lines of their own`);
        level(events[open].line + 1, events[last].line, depth + 1);
        return;
      }
      if (typeName(first, last) === SPLIT_TYPE) { split(start, endLine, first, last, depth + 1); return; }
      add(chunks, start, endLine);
    });
  }

  level(0, lines.length, 0);
  return { usings: usings.join("\n"), namespace, chunks, heads };
}

// Compares two { name: text } maps. Returns a list of differences (empty when
// the change only moved code).
function compare(before, after) {
  const problems = [];
  const cutAll = (files) => {
    const out = {};
    for (const name of Object.keys(files).sort()) {
      try { out[name] = cut(files[name], name); } catch (error) { problems.push(error.message); }
    }
    return out;
  };
  const b = cutAll(before);
  const a = cutAll(after);
  if (problems.length) return problems;
  const main = b[MAIN_FILE];
  for (const name of Object.keys(a)) {
    const model = b[name] || main;
    if (!model) { problems.push(`${name}: no ${MAIN_FILE} before to compare its using block with`); continue; }
    if (a[name].usings !== model.usings) problems.push(`${name}: using block differs from ${b[name] ? "its own before" : MAIN_FILE + " before"}`);
    if (a[name].namespace !== model.namespace) problems.push(`${name}: namespace ${a[name].namespace} differs from ${model.namespace}`);
  }
  const allowed = new Set(ALLOWED);
  const bag = (cuts, key) => {
    const map = new Map();
    for (const name of Object.keys(cuts)) {
      for (const chunk of cuts[name][key]) {
        if (allowed.has(chunk.text)) continue;
        if (!map.has(chunk.text)) map.set(chunk.text, []);
        map.get(chunk.text).push(chunk);
      }
    }
    return map;
  };
  for (const key of ["chunks", "heads"]) {
    const was = bag(b, key);
    const now = bag(a, key);
    const describe = (chunk) => `${chunk.file}:${chunk.line}: ${chunk.text.split("\n").find((l) => l.trim() && !/^\s*\/\//.test(l)) || chunk.text.split("\n")[0]}`.replace(/\s+/g, " ");
    for (const [text, list] of was) {
      const left = list.length - (now.get(text) || []).length;
      for (let k = 0; k < left; k++) problems.push(`only before: ${describe(list[list.length - 1 - k])}`);
    }
    for (const [text, list] of now) {
      const left = list.length - (was.get(text) || []).length;
      for (let k = 0; k < left; k++) problems.push(`only after: ${describe(list[list.length - 1 - k])}`);
    }
  }
  return problems;
}

function readRevision(root, revision) {
  const names = execFileSync("git", ["ls-tree", "--name-only", revision, "app/"], { cwd: root, encoding: "utf8" })
    .split("\n").map((p) => path.basename(p)).filter((n) => n.endsWith(".cs") && !SKIP_FILES.has(n));
  const files = {};
  for (const name of names) files[name] = execFileSync("git", ["show", `${revision}:app/${name}`], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return files;
}

function readTree(root) {
  const dir = path.join(root, "app");
  const files = {};
  for (const name of fs.readdirSync(dir).filter((n) => n.endsWith(".cs") && !SKIP_FILES.has(n))) files[name] = fs.readFileSync(path.join(dir, name), "utf8");
  return files;
}

module.exports = { cut, compare, normalise, ALLOWED };

if (require.main === module) {
  const revision = process.argv[2];
  if (!revision) {
    console.error("usage: node scripts/check-csharp-moves.js <revision>");
    process.exitCode = 2;
  } else {
    const root = path.join(__dirname, "..");
    const before = readRevision(root, revision);
    const after = readTree(root);
    const problems = compare(before, after);
    const count = (files) => Object.values(files).reduce((sum, t) => sum + cut(t, "").chunks.length, 0);
    if (problems.length) {
      for (const p of problems) console.log(p);
      console.log(`${problems.length} difference(s): not only moves`);
      process.exitCode = 1;
    } else {
      console.log(`only moves: ${count(before)} chunks in ${Object.keys(before).length} files at ${revision}, ${count(after)} in ${Object.keys(after).length} files now`);
    }
  }
}
