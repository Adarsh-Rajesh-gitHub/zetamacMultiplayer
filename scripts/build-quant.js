#!/usr/bin/env node
/*
 * build-quant.js
 * -------------------------------------------------------------------------
 * One-shot, committed converter: parses QTRADER_ANSWERED.md (a personal
 * compilation of real quant-trading interview / online-assessment
 * recollections, each with a checked answer) into public/data/quant.json,
 * keeping ONLY the questions that can be auto-graded against a single typed
 * value.
 *
 * Usage:
 *   node scripts/build-quant.js [path/to/QTRADER_ANSWERED.md] [out.json]
 * Defaults:
 *   src = ~/QTRADER_ANSWERED.md   out = public/data/quant.json
 *
 * Parsing approach (per plan):
 *   - Blocks split on `^### `; the enclosing `^## Firm  (n)` heading gives the
 *     firm. The statement is the text between the `### N. `ID` · meta` header
 *     line and the `**Answer:**` line.
 *   - A block tagged `<sub>guidance, no single correct value ...</sub>` is
 *     DROPPED (behavioural / open-ended, no gradeable value).
 *
 * Classification of the answer text, FIRST MATCH WINS:
 *   1. `^\(?[A-E]\)?\s*[:.\-)]\s` or a bare letter        -> choice
 *   2. `^(Yes|No)\b` (followed by end/punctuation)         -> yesno
 *   3. leading number / fraction / `$` / `%`               -> numeric
 *   4. three words or fewer with no digits                 -> text
 *   5. all numeric tokens collapse to one distinct value,
 *      answer under 120 chars                              -> numeric (recovered)
 *   6. otherwise                                           -> DROPPED (multi-part
 *                                                             prose / underspecified)
 *
 * Two deliberate, documented refinements over a naive reading of the rules,
 * required to reproduce the intended ~88-question keep set and, above all, to
 * honour the grading contract (a record must expose a single canonical value):
 *   - Rule 2 requires Yes/No to be followed by end-of-string or punctuation,
 *     so guidance prose such as "No single numeric answer ..." (which is NOT
 *     always tagged as guidance in the source, e.g. SIG-007) is not mis-graded
 *     as the literal answer "no".
 *   - Rule 3 drops a leading token that does not parse to a FINITE number
 *     (e.g. OMC-007 "98 / 0 / 1 / 0 / 1" -> 98/0), since it cannot be graded.
 *
 * A handful of kept records are known heuristic edge cases where the leading
 * token is not the semantically ideal answer (times, exponent expressions,
 * multi-value lists, a choice question whose answer led with the value). They
 * are reported by the diagnostics block below and in the accompanying review;
 * the full original answer line is preserved in `working` so nothing is lost.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

// --------------------------------------------------------------------------
// Config
// --------------------------------------------------------------------------
const SRC = process.argv[2] || path.join(os.homedir(), 'QTRADER_ANSWERED.md');
const OUT =
  process.argv[3] ||
  path.join(__dirname, '..', 'public', 'data', 'quant.json');

const ATTRIBUTION =
  'Real quant-trading interview and online-assessment questions, recollected ' +
  'and compiled from public sources (Glassdoor, Wall Street Oasis, ' +
  '1point3acres, Reddit, GitHub, blogs) for personal/educational practice. ' +
  'Answers were independently recomputed where possible. Not for redistribution.';

// --------------------------------------------------------------------------
// Correction policy (applied AFTER classification)
// --------------------------------------------------------------------------
// A wrong auto-grader is worse than a missing question. The first-match-wins
// classifier captures a leading numeric token, which occasionally misrepresents
// the true final answer (clock times, exponent bases, parametric formulas,
// multi-value answers). Every such record was re-read against its source block
// and is handled here:
//   * DROP_IDS  — the true answer is not a single gradeable token; drop it.
//   * OVERRIDES — the true intended answer is one clean value (or the item is
//                 really multiple choice); set it explicitly.
// Each entry is commented with the reason it was flagged in the numeric audit.

const DROP_IDS = {
  'SIG-043': 'clock time "11:40 am" — no single gradeable float',
  'GRES-002': 'parametric Fibonacci/recurrence tiling formula (F_{n+1}; 4a-a) — no single value',
  '5RINGS-002': 'multi-part Fermi estimation (tennis balls ~300 + 3^3.4 + confidence interval) — no single intended value',
  'SIG-019': 'parametric formula "1 + n + n(n-1)/6" — depends on n',
  'SIG-005': 'answer depends on a balance diagram absent from the statement; unsolvable from text (other sittings give 8 or 48 lb)',
  'GRES-010': 'two-part question with two distinct answers (1/3 plain, 13/27 Tuesday) — no single value',
  'OMC-010': 'multi-part (36 for sum 10, 45 for 11, C(n-1,2) in general) — no single value',
  'CTC-005': 'three separate computations (5/32, 7/12, 34*45=1530) — no single value',
  'JUMP-017': 'parametric formula 2^(n-1)/n! — depends on n',
  'SQP-005': 'parametric formula for the sum of squares n(n+1)(2n+1)/6 — no single value',
};

const OVERRIDES = {
  // Audit: leading token "1" was the formula prefix "1 - 365!/..."; the
  // derivation's stated final value is the birthday-collision probability.
  'JUMP-021': { answer: '0.2529', answerValue: 0.2529 },
  // Audit: leading token "6" was the first operand; the question asks for the
  // product minus 263, i.e. 6*76 - 263 = 456 - 263 = 193.
  'DAVINCI-002': { answer: '193', answerValue: 193 },
  // Really a multiple-choice item (correct option D). Grade on the letter for
  // type-correctness; the numeric value 3/5 also graded correctly before.
  'CIT-020': { answerType: 'choice', answer: 'D', answerValue: null },
};

// Short, human display names per company key (for the `title` field).
const SHORT_NAME = {
  sig: 'Susquehanna',
  cit: 'Citadel',
  gres: 'G-Research',
  omc: 'Old Mission',
  ms: 'Morgan Stanley',
  opt: 'Optiver',
  jump: 'Jump',
  '5rings': 'Five Rings',
  tower: 'Tower',
  ctc: 'CTC',
  mw: 'Marshall Wace',
  maven: 'Maven',
  davinci: 'Da Vinci',
  sqp: 'Squarepoint',
  virtu: 'Virtu',
  akuna: 'Akuna',
  mako: 'Mako',
  des: 'D. E. Shaw',
  drw: 'DRW',
  g1: 'Group One',
  js: 'Jane Street',
  bam: 'Balyasny',
  belv: 'Belvedere',
  bw: 'Bridgewater',
  flow: 'Flow Traders',
  ingen: 'Ingensoma',
  p72: 'Point72',
  '2sig': 'Two Sigma',
  valk: 'Valkyrie',
};

// --------------------------------------------------------------------------
// Numeric helpers
// --------------------------------------------------------------------------

// Matches a numeric token: a fraction (a/b, spaces allowed), or a plain
// number, each optionally prefixed by `$` and suffixed by `%`. Fraction
// alternative is listed first so it wins over its own leading integer.
const NUM_TOKEN =
  '\\$?\\d[\\d,]*(?:\\.\\d+)?\\s*\\/\\s*\\d[\\d,]*(?:\\.\\d+)?%?' +
  '|\\$?\\d[\\d,]*(?:\\.\\d+)?%?';
const NUM_TOKEN_RE = new RegExp(NUM_TOKEN, 'g');
const LEADING_NUM_RE = new RegExp('^(?:' + NUM_TOKEN + ')');

// Parse one matched numeric token to a float (handles $, commas, %, fraction).
function tokenValue(tok) {
  let s = tok.replace(/[$,]/g, '').trim();
  let pct = false;
  if (s.endsWith('%')) {
    pct = true;
    s = s.slice(0, -1).trim();
  }
  let v;
  const fm = s.match(/^(-?\d+(?:\.\d+)?)\s*\/\s*(-?\d+(?:\.\d+)?)$/);
  if (fm) {
    const den = parseFloat(fm[2]);
    v = den === 0 ? Infinity : parseFloat(fm[1]) / den;
  } else {
    v = parseFloat(s);
  }
  if (pct) v /= 100;
  return v;
}

// Clean a leading numeric token into a canonical, parseNumeric-friendly answer
// string: drop `$`, commas and internal spaces; keep the fraction slash.
function cleanNumericAnswer(tok) {
  return tok.replace(/[$,\s]/g, '');
}

// All distinct finite numeric values mentioned in the answer text.
function distinctValues(text) {
  const seen = [];
  const matches = text.match(NUM_TOKEN_RE) || [];
  for (const m of matches) {
    const v = tokenValue(m);
    if (!Number.isFinite(v)) continue;
    const dup = seen.some((s) => {
      const scale = Math.max(1, Math.abs(s), Math.abs(v));
      return Math.abs(s - v) <= 1e-3 * scale;
    });
    if (!dup) seen.push(v);
  }
  return { values: seen, count: matches.length };
}

// --------------------------------------------------------------------------
// Classification
// --------------------------------------------------------------------------
// The delimiter class deliberately EXCLUDES ')': every genuine multiple-choice
// recollection (the Citadel datathon) writes "B:" / "D -", whereas a
// free-response answer that merely echoes an option label as "D) 9/6" should be
// graded on its numeric value, not the letter.
const CHOICE_RE = /^\(?([A-E])\)?\s*[:.\-]\s/;
const BARE_LETTER_RE = /^\(?([A-E])\)?[.)]?\s*$/;
// Yes/No must be followed by end-of-string or punctuation (a decision), not by
// another word ("No single numeric answer ...", "No numeric answer ...").
const YESNO_RE = /^(Yes|No)\b\s*(?:$|[.,;:!?)\u2014-])/i;
// A single capitalised word followed by a spaced dash clarification, e.g.
// "Thursday - unless a 29 February ..." -> the answer is the one word.
const TEXT_CLARIFY_RE = /^([A-Z][a-zA-Z]*)\s+[\u2014-]\s/;

function classify(answer) {
  const a = answer.trim();

  // 1. multiple choice
  let m = a.match(CHOICE_RE) || a.match(BARE_LETTER_RE);
  if (m) return { type: 'choice', answer: m[1].toUpperCase(), value: null };

  // 2. yes / no
  m = a.match(YESNO_RE);
  if (m) {
    return { type: 'yesno', answer: m[1].toLowerCase(), value: null };
  }

  // 3. leading number / fraction / $ / %
  m = a.match(LEADING_NUM_RE);
  if (m) {
    const v = tokenValue(m[0]);
    if (Number.isFinite(v)) {
      return { type: 'numeric', answer: cleanNumericAnswer(m[0]), value: v };
    }
    // Non-finite leading token (e.g. "98 / 0 ...") -> ungradeable -> drop.
    return { type: null, reason: 'numeric-nonfinite' };
  }

  // 4. short free text (<= 3 words, no digits), or a one-word answer carrying a
  //    dash-introduced caveat.
  if (!/\d/.test(a) && a.split(/\s+/).length <= 3) {
    const clean = a.replace(/[.\s]+$/, '').trim();
    if (clean) return { type: 'text', answer: clean, value: null };
  }
  m = a.match(TEXT_CLARIFY_RE);
  if (m) return { type: 'text', answer: m[1], value: null };

  // 5. recovered numeric: >=2 numeric tokens all collapsing to one distinct
  //    value. Kept when the answer is short, or when it is an explicit "="
  //    restatement chain (e.g. "P(...) = 15/36 = 5/12 (0.4167)"); the latter
  //    lets a genuine single value survive a trailing behavioural aside while
  //    still excluding prose whose equal tokens are incidental (e.g. several
  //    zeros in a stopping-time answer with no "=").
  {
    const { values, count } = distinctValues(a);
    if (count >= 2 && values.length === 1 && (a.length < 120 || a.includes('='))) {
      const lead = a.match(NUM_TOKEN_RE)[0];
      return {
        type: 'numeric',
        answer: cleanNumericAnswer(lead),
        value: values[0],
        recovered: true,
      };
    }
  }

  // 6. otherwise dropped (multi-part prose / underspecified)
  return { type: null, reason: 'multi-part-prose' };
}

// --------------------------------------------------------------------------
// Parsing the markdown
// --------------------------------------------------------------------------
function stripFirmHeading(line) {
  // "## Susquehanna International Group  (53)" -> "Susquehanna International Group"
  return line
    .replace(/^##\s+/, '')
    .replace(/\s*\(\d+\)\s*$/, '')
    .trim();
}

function extractYear(dateStr) {
  const m = (dateStr || '').match(/\b(?:19|20)\d{2}\b/);
  return m ? m[0] : 'unknown';
}

function parseBlocks(md) {
  const lines = md.split(/\r?\n/);
  const headerRe = /^###\s+\d+\.\s*`([^`]+)`\s*·\s*(.*)$/;

  // Index of every question-header line, plus a sentinel at EOF.
  const heads = [];
  let currentFirm = null;
  const firmForLine = new Array(lines.length).fill(null);
  for (let i = 0; i < lines.length; i++) {
    if (/^##\s+/.test(lines[i]) && !/^###/.test(lines[i])) {
      currentFirm = stripFirmHeading(lines[i]);
    }
    firmForLine[i] = currentFirm;
    if (headerRe.test(lines[i])) heads.push(i);
  }
  heads.push(lines.length);

  const blocks = [];
  for (let h = 0; h < heads.length - 1; h++) {
    const start = heads[h];
    const end = heads[h + 1];
    const hm = lines[start].match(headerRe);
    if (!hm) continue;

    const id = hm[1].trim();
    const metaParts = hm[2].split('·').map((s) => s.trim());
    // metaParts = [ `A` , role , stage , date... ]
    const stage = (metaParts[2] || 'unknown').replace(/`/g, '').trim() || 'unknown';
    const dateRaw = metaParts.slice(3).join(' · ').replace(/`/g, '').trim();

    // Collect the body lines of this block.
    const body = lines.slice(start + 1, end);

    // statement = lines up to (not including) the **Answer:** line.
    const answerIdx = body.findIndex((l) => /^\*\*Answer:\*\*/.test(l.trim()));
    const stmtLines = (answerIdx === -1 ? body : body.slice(0, answerIdx))
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !/^---$/.test(l));
    const statement = stmtLines.join(' ').replace(/\s+/g, ' ').trim();

    const grab = (re) => {
      const l = body.find((x) => re.test(x.trim()));
      return l ? l.trim().replace(re, '').trim() : '';
    };
    const answerLine = grab(/^\*\*Answer:\*\*\s*/);
    const workingText = grab(/^\*Working:\*\s*/);
    const assumptionText = grab(/^\*Assumption:\*\s*/);

    const isGuidance = body.some((l) =>
      l.includes('guidance, no single correct value')
    );

    let sourceUrl = null;
    const srcLine = body.find((l) => /<sub>\s*Source:/.test(l));
    if (srcLine) {
      const mm = srcLine.match(/\[link\]\(([^)]+)\)/);
      if (mm) sourceUrl = mm[1].trim();
    }

    blocks.push({
      id,
      firm: firmForLine[start],
      stage,
      dateRaw,
      statement,
      answerLine,
      workingText,
      assumptionText,
      isGuidance,
      sourceUrl,
    });
  }
  return blocks;
}

// --------------------------------------------------------------------------
// Build records
// --------------------------------------------------------------------------
function companyKeyFromId(id) {
  const prefix = id.split('-')[0];
  return prefix.toLowerCase();
}

function buildWorking(block, cls) {
  const parts = [];
  const full = block.answerLine.trim();
  // Preserve the full original answer line when the canonical token dropped
  // information (prose, multiple values, units, restatements).
  if (cls.answer == null || String(cls.answer) !== full) {
    parts.push('Answer: ' + full);
  }
  if (block.workingText) parts.push(block.workingText);
  if (block.assumptionText) parts.push('Assumption: ' + block.assumptionText);
  return parts.join('\n\n');
}

function main() {
  const md = fs.readFileSync(SRC, 'utf8');
  const blocks = parseBlocks(md);

  const kept = [];
  const dropped = [];
  const firmKeys = {}; // firm -> Set(companyKey) to verify consistency

  for (const b of blocks) {
    const companyKey = companyKeyFromId(b.id);
    (firmKeys[b.firm] = firmKeys[b.firm] || new Set()).add(companyKey);

    if (b.isGuidance) {
      dropped.push({ id: b.id, firm: b.firm, reason: 'guidance' });
      continue;
    }
    // Correction policy: drop records whose true answer is not a single
    // gradeable token (re-read from source; see DROP_IDS).
    if (DROP_IDS[b.id]) {
      dropped.push({ id: b.id, firm: b.firm, reason: 'policy-drop', detail: DROP_IDS[b.id] });
      continue;
    }
    const cls = classify(b.answerLine);
    if (!cls.type) {
      dropped.push({ id: b.id, firm: b.firm, reason: cls.reason });
      continue;
    }

    const shortName = SHORT_NAME[companyKey] || (b.firm || '').split(/\s+/)[0];
    const title = `${shortName} · ${b.stage} · ${extractYear(b.dateRaw)}`;

    const rec = {
      id: b.id,
      company: b.firm,
      companyKey,
      title,
      statement: b.statement,
      answerType: cls.type,
      answer: cls.answer,
      answerValue: cls.type === 'numeric' ? cls.value : null,
      working: buildWorking(b, cls),
      sourceUrl: b.sourceUrl,
      ...(cls.recovered ? { _recovered: true } : {}),
    };

    // Correction policy: fix a wrong value or reclassify a mis-typed record.
    // The full original answer line remains preserved in `working`.
    const ov = OVERRIDES[b.id];
    if (ov) {
      if (ov.answerType) rec.answerType = ov.answerType;
      if ('answer' in ov) rec.answer = ov.answer;
      if ('answerValue' in ov) rec.answerValue = ov.answerValue;
      rec._corrected = true;
    }

    kept.push(rec);
  }

  // Emit (strip internal flags from the JSON payload).
  const problems = kept.map(({ _recovered, _corrected, ...rec }) => rec);
  const payload = { attribution: ATTRIBUTION, problems };
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(payload, null, 2) + '\n');

  // ------------------------------------------------------------------ report
  const byFirm = {};
  const byType = {};
  for (const r of kept) {
    (byFirm[r.company] = byFirm[r.company] || { key: r.companyKey, n: 0 }).n++;
    byType[r.answerType] = (byType[r.answerType] || 0) + 1;
  }
  const dropReasons = {};
  for (const d of dropped) dropReasons[d.reason] = (dropReasons[d.reason] || 0) + 1;

  const log = (...a) => process.stderr.write(a.join(' ') + '\n');
  log('=== build-quant.js ===');
  log(`source        : ${SRC}`);
  log(`output        : ${OUT}`);
  log(`blocks parsed : ${blocks.length}`);
  log(`kept          : ${kept.length}`);
  log(`dropped       : ${dropped.length}`);
  log('drop reasons  : ' + JSON.stringify(dropReasons));
  log('answerTypes   : ' + JSON.stringify(byType));
  log('');
  log('kept per firm (firm -> count [key]):');
  const firmOrder = Object.keys(byFirm).sort((x, y) => byFirm[y].n - byFirm[x].n);
  for (const f of firmOrder) log(`  ${byFirm[f].n}\t${byFirm[f].key}\t${f}`);
  log('');
  log('firms with < 3 kept (Other-firms bucket):');
  for (const f of firmOrder) {
    if (byFirm[f].n < 3) log(`  ${byFirm[f].n}\t${byFirm[f].key}\t${f}`);
  }
  // Verify every firm maps to exactly one companyKey.
  for (const f of Object.keys(firmKeys)) {
    if (firmKeys[f].size !== 1) {
      log(`!! WARNING: firm "${f}" has multiple keys: ${[...firmKeys[f]].join(', ')}`);
    }
  }
  const recovered = kept.filter((r) => r._recovered).map((r) => r.id);
  log('');
  log('rule-5 recovered-from-prose: ' + JSON.stringify(recovered));
  log('');
  log('correction policy — dropped:');
  for (const d of dropped)
    if (d.reason === 'policy-drop') log(`  DROP  ${d.id}\t${d.detail}`);
  log('correction policy — overridden:');
  for (const r of kept)
    if (r._corrected)
      log(`  FIX   ${r.id}\t-> ${r.answerType} answer=${JSON.stringify(r.answer)} value=${JSON.stringify(r.answerValue)}`);

  if (process.env.QUANT_DEBUG) {
    const byBlock = Object.fromEntries(blocks.map((b) => [b.id, b]));
    log('');
    log('--- DEBUG: choice records ---');
    for (const r of kept)
      if (r.answerType === 'choice')
        log(`  ${r.companyKey}\t${r.id}\t${r.answer}\t| ${byBlock[r.id].answerLine.slice(0, 70)}`);
    log('');
    log('--- DEBUG: text records ---');
    for (const r of kept)
      if (r.answerType === 'text')
        log(`  ${r.companyKey}\t${r.id}\t${r.answer}\t| ${byBlock[r.id].answerLine.slice(0, 60)}`);
    log('');
    log('--- DEBUG: blocks whose numeric tokens collapse to ONE value ---');
    for (const b of blocks) {
      if (b.isGuidance) continue;
      const { values, count } = distinctValues(b.answerLine);
      if (count >= 2 && values.length === 1) {
        const st = kept.find((k) => k.id === b.id);
        log(
          `  ${st ? st.answerType : 'DROP'}\tlen=${b.answerLine.length}\teq=${b.answerLine.includes('=')}\t${b.id}\t| ${b.answerLine.slice(0, 55)}`
        );
      }
    }
    const focus = (process.env.QUANT_DEBUG_FIRMS || 'sig,opt').split(',');
    log('');
    log(`--- DEBUG: dropped in [${focus.join(',')}] ---`);
    for (const d of dropped) {
      if (d.reason === 'guidance') continue;
      if (!focus.includes(companyKeyFromId(d.id))) continue;
      log(`  ${d.reason}\t${d.id}\t| ${byBlock[d.id].answerLine.slice(0, 90)}`);
    }
  }
}

main();
