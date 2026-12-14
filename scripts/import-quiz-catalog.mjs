import { parseArgs } from 'node:util';
import { normalizeText } from '../lib/contracts/quiz.ts';
import { adapters, candidate, readLocal } from './quiz-catalog/sources.mjs';
import { evaluate, loadBooklet, loadMetadata, loadReview, parseKey } from './quiz-catalog/review.mjs';
import { readOriginals } from './quiz-catalog/originals.mjs';

const string = { type: 'string' };
const flag = { type: 'boolean' };
const controller = new AbortController();
process.once('SIGINT', () => controller.abort());
const report = { scanned: 0, reasons: {}, eligible: 0, byDiscipline: {}, inserted: 0, duplicates: 0 };
let stage = 'arguments';

function increment(record, name) {
  record[name] = (record[name] ?? 0) + 1;
}

async function persist(items, target, originals = false) {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  // Never inherit a deployed application's URL, follow redirects or send credentials to a supplied source.
  if (!key || !target || !url || new URL(url).host !== target ||
      !/^(?:http:\/\/127\.0\.0\.1:\d{2,5}|https:\/\/[a-z0-9]{20}\.supabase\.co)$/.test(url)) {
    throw new Error('Refusing target');
  }
  const body = JSON.stringify({ p_items: items });
  if (Buffer.byteLength(body) > 900_000) throw new Error('Batch too large');
  const rpc = originals ? 'import_quiz_originals' : 'import_quiz_questions';
  const response = await fetch(`${url}/rest/v1/rpc/${rpc}`, {
    method: 'POST', redirect: 'error', body,
    headers: { apikey: key, authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
  });
  if (!response.ok || !response.body) throw new Error('Import failed');
  let result = '';
  for await (const chunk of response.body) {
    if (result.length + chunk.byteLength > 1024) throw new Error('Oversized response');
    result += Buffer.from(chunk).toString('utf8');
  }
  const [counts] = JSON.parse(result);
  if (![counts.inserted, counts.duplicates].every((n) => Number.isSafeInteger(n) && n >= 0)
      || counts.inserted + counts.duplicates !== items.length) throw new Error('Unexpected response');
  report.inserted += counts.inserted;
  report.duplicates += counts.duplicates;
}

async function run() {
  const { values: args } = parseArgs({ options: {
    source: string, year: string, input: string, key: string, booklet: string, exam: string,
    metadata: string, codes: string, reviews: string, target: string, after: string,
    apply: flag, 'dry-run': flag, list: flag,
  } });
  const year = Number(args.year);
  const provider = args.source;
  const after = Number(args.after ?? 0);
  if (provider === 'aprovia') {
    const allowed = ['source', 'input', 'target', 'apply', 'dry-run', 'after'];
    if (!args.input || Object.keys(args).some((name) => !allowed.includes(name))
        || (args.apply && (args['dry-run'] || !args.target)) || !Number.isInteger(after) || after < 0) {
      throw new Error('Invalid arguments');
    }
    Object.assign(report, { provider, dryRun: !args.apply, after });
    stage = 'originals';
    const items = readOriginals(args.input);
    if (after > items.length) throw new Error('Invalid position');
    report.scanned = report.eligible = items.length;
    for (const item of items) increment(report.byDiscipline, item.discipline);
    if (!args.apply) return;
    stage = 'persistence';
    for (let i = after; i < items.length; i += 10) {
      const batch = items.slice(i, i + 10);
      await persist(batch, args.target, true);
      report.after += batch.length;
      console.log(JSON.stringify({ after: report.after, inserted: report.inserted, duplicates: report.duplicates }));
    }
    return;
  }
  if (!Object.hasOwn(adapters, provider) || (!args.input && (provider !== 'inep' || !args.exam))
      || !Number.isInteger(year) || year < 2009 || year > 2099
      || !Number.isInteger(after) || after < 0 || after > 180 || (!!args.key !== !!args.booklet)
      || (!!args.metadata !== !!args.codes) || (args.exam && !args.key) || (args.reviews && !args.exam)
      || (args.apply && (args['dry-run'] || !args.target || !args.reviews))) {
    throw new Error('Invalid arguments');
  }
  Object.assign(report, { provider, year, dryRun: !args.apply, after });
  stage = 'answerKey';
  const keys = args.key ? parseKey(readLocal(args.key, 64_000), year, args.booklet) : null;
  stage = 'exam';
  const exam = loadBooklet(args.exam, args.booklet, year);
  stage = 'metadata';
  const metadata = loadMetadata(args.metadata, args.codes, keys);
  stage = 'reviews';
  const reviews = loadReview(args.reviews);
  stage = 'source';
  const adapter = adapters[provider];
  const rows = adapter.read(args.input, year, { exam, keys });
  const approved = [];
  const seen = new Set();
  const matched = new Set();
  for (const read of rows) {
    report.scanned++;
    let item;
    try {
      item = candidate(adapter, read(), year, provider);
    } catch {
      increment(report.reasons, 'invalid');
      continue;
    }
    if (item.reason) {
      increment(report.reasons, item.reason);
      continue;
    }
    const { reason, question } = evaluate(item, {
      year, provider, keys, booklet: args.booklet, reviews, metadata, exam,
    });
    if (args.list) console.log(JSON.stringify({
      number: item.number, digest: item.digest, status: reason ?? 'eligible',
    }));
    if (reason) {
      increment(report.reasons, reason);
      continue;
    }
    const stem = normalizeText(question.text);
    if (seen.has(stem)) {
      increment(report.reasons, 'duplicate');
      continue;
    }
    seen.add(stem);
    matched.add(item.digest);
    increment(report.byDiscipline, question.discipline);
    approved.push(question);
  }
  report.eligible = approved.length;
  stage = 'reviewMatch';
  // A changed export, mismatched key or incomplete approval invalidates the entire write plan.
  if (!rows.length || matched.size !== reviews.size || approved.length !== matched.size) {
    throw new Error('Unmatched review');
  }
  if (!args.apply) return;
  stage = 'persistence';
  const remaining = approved.filter((q) => q.provenance.number > after)
    .sort((a, b) => a.provenance.number - b.provenance.number);
  for (let i = 0; i < remaining.length; i += 10) {
    const batch = remaining.slice(i, i + 10);
    await persist(batch, args.target);
    report.after = batch.at(-1).provenance.number;
    console.log(JSON.stringify({ after: report.after, inserted: report.inserted, duplicates: report.duplicates }));
  }
}

try {
  await run();
  console.log(JSON.stringify(report));
} catch {
  // Input, credentials, provider diagnostics and question contents stay private.
  console.error(JSON.stringify({ ...report, failedAt: stage }));
  process.exitCode = 1;
}
