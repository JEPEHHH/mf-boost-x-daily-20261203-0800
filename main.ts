// main.ts, root of the entry. Node 22, standard library only, no network, no clock, no files outside this repo.
//
// Two jobs, both done before the scoring ever happens:
//   1. my list of posts (POSTS.json) is copied to /output exactly as the grader wants it;
//   2. every post on it is checked here rather than on X: address shape, author, the tie, the words, make.fun or
//      the tag, the play code, and the like that has to sit on the make.fun post the post answers.
//
// Nothing in here is scored and the house trusts none of it: the counts come from the house's own read of X. What
// it buys me is a broken list failing loudly on my machine instead of quietly at the gate, so a bad post costs a
// minute and not an entry.
//
// The bookkeeping the checks read sits in POSTS.json beside the posts. The house only reads the "posts" array;
// every other field (who made the post, what it answers, whether that answer is liked) is mine and ignored there.

import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const REPO_DIR = process.env.MAKEFUN_BOT_DIR ?? '.';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const LIST = 'POSTS.json';
const MAX_POSTS = 4;
const TWEET_BYTES = 280;
const POOL_FLOOR = '2127714998575321542';

// addresses as X hands them out; www. and mobile. and i/web/ are all the same post
const ADDRESS = /^https:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\/([A-Za-z0-9_]{1,15}|i\/web)\/status\/(\d{6,25})(?:[/?#].*)?$/;

type Answer = { url: string; liked: boolean };
type Row = {
  url: string;
  author?: string;
  kind?: 'quote' | 'reply';
  answers?: Answer;
  words?: string;
  step?: 'write' | 'edit';
  media?: boolean;
};
type Sheet = { posts: Row[] };
type Problem = { row: number; slug: string; why: string };
type Address = { handle: string; id: string };

// ---------------------------------------------------------------- small helpers over one row

// a usable address or nothing; www. and mobile. and i/web/ all name the same post
function addressOf(raw: unknown): Address | null {
  if (typeof raw !== 'string') return null;
  const hit = ADDRESS.exec(raw.trim());
  return hit ? { handle: hit[1].toLowerCase(), id: hit[2] } : null;
}

// the address read twice, once as the post and once as the make.fun post it answers
function tied(row: Row): { post: Address; pool: Address } | null {
  const post = addressOf(row.url);
  const pool = row.answers ? addressOf(row.answers.url) : null;
  return post && pool ? { post, pool } : null;
}

// the words as the house strips them: links, mentions, the code, make.fun, case, punctuation and emoji all go.
// What is left is what X would compare, so it is also what decides whether a post is a copy of another.
function remaining(row: Row): string[] {
  return (row.words ?? '')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/@[A-Za-z0-9_]+/g, ' ')
    .replace(/\bmakefun-[a-z]+(?:-[a-z]+){2,}\b/g, ' ')
    .replace(/\bmake\.fun\b/gi, ' ')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
}

// the bytes X measures against its 280
function size(row: Row): number {
  return Buffer.byteLength(row.words ?? '', 'utf8');
}

// make.fun, the tag or a bare link to the site, all of them in the post's own words
function named(row: Row): boolean {
  const text = row.words ?? '';
  return /@makefunai\b/i.test(text) || /\bmake\.fun\b/i.test(text) || /https?:\/\/(?:[\w-]+\.)*make\.fun\b/i.test(text);
}

function code(row: Row): string | null {
  const hit = /\bmakefun-[a-z]+(?:-[a-z]+){2,}\b/.exec((row.words ?? '').toLowerCase());
  return hit ? hit[0] : null;
}

// ---------------------------------------------------------------- the rules

function inspect(row: Row, slug: string): string[] {
  const out: string[] = [];
  const both = tied(row);

  if (!addressOf(row.url)) {
    out.push('the url is not an X post address of the shape https://x.com/<handle>/status/<id>');
  } else if (addressOf(row.url)?.handle === 'makefunai') {
    out.push('a post of @makefunai itself ties to nothing');
  }

  if (slug !== 'write' && slug !== 'edit') out.push('step has to say write or edit');
  if (size(row) > TWEET_BYTES) out.push(`${size(row)} bytes of text, X keeps ${TWEET_BYTES}`);
  if (!named(row)) out.push('neither make.fun nor the @makefunai tag in the words, so the gate would refuse it');
  if (!code(row)) out.push('no makefun- code in the words');

  if (!both) out.push('nothing recorded for the make.fun post it answers');
  else {
    const { pool } = both;
    if (pool.handle !== 'makefunai') out.push('the post answered is not one of make.fun\'s');
    if (BigInt(pool.id) < BigInt(POOL_FLOOR)) out.push(`make.fun post ${pool.id} sits below the pool floor ${POOL_FLOOR}`);
    if (row.kind !== 'quote' && row.kind !== 'reply') out.push('kind has to be quote or reply, a plain repost ties to nothing');
    if (row.answers?.liked !== true) out.push(`the make.fun post answered (${pool.id}) is not liked yet, the gate refuses that`);
  }
  if (!remaining(row).length) out.push('no words left of its own once make.fun, the tag and the code go');
  return out;
}

// post-id order, and X climbs with time: a row that does not climb is a row that got swapped by accident
function order(sheet: Sheet): Problem[] {
  const found: Problem[] = [];
  let before = 0n;
  sheet.posts.forEach((row, index) => {
    const post = addressOf(row.url);
    if (!post) return;
    const now = BigInt(post.id);
    if (before && now <= before) found.push({ row: index, slug: row.url ?? '?', why: `id ${post.id} does not climb past the row before it` });
    before = now;
  });
  return found;
}

// an answer per row and no make.fun post answered twice: the list has one post of mine per make.fun post
function pairings(sheet: Sheet): Problem[] {
  const found: Problem[] = [];
  const answered = new Map<string, number>();
  sheet.posts.forEach((row, index) => {
    const pool = row.answers ? addressOf(row.answers.url) : null;
    if (!pool) return;
    const before = answered.get(pool.id);
    if (before !== undefined) found.push({ row: index, slug: row.url ?? '?', why: `make.fun post ${pool.id} is already answered by post ${before + 1}, one each` });
    answered.set(pool.id, index);
  });
  return found;
}

// checks that look at the list as a whole rather than at one row
function inspectList(sheet: Sheet): Problem[] {
  const found: Problem[] = [];
  const posts = new Set<string>();
  let handle = '';

  sheet.posts.forEach((row, index) => {
    const add = (why: string) => found.push({ row: index, slug: row.url ?? '?', why });
    const post = addressOf(row.url);

    if (post) {
      if (posts.has(post.id)) add(`post ${post.id} appears twice, the gate reads it once and the list counts it twice`);
      posts.add(post.id);

      if (!handle) handle = post.handle;
      else if (post.handle !== handle) add(`made by @${post.handle} while the list opens on @${handle}`);
      if (row.author && row.author.toLowerCase() !== post.handle) add(`the bookkeeping says @${row.author} and the address says @${post.handle}`);
    }
  });

  const perRow = sheet.posts.flatMap((row, index) => inspect(row, row.step ?? '').map((why) => ({ row: index, slug: row.url ?? '?', why })));
  return found.concat(perRow, order(sheet), pairings(sheet));
}

function clashes(sheet: Sheet): Problem[] {
  const found: Problem[] = [];
  const seen = new Map<string, number>();
  sheet.posts.forEach((row, index) => {
    const left = remaining(row).join(' ');
    if (!left) return;
    const first = seen.get(left);
    if (first === undefined) seen.set(left, index);
    else found.push({ row: index, slug: row.url ?? '?', why: `the same words as post ${first + 1} once the refs go` });
  });
  return found;
}

// ---------------------------------------------------------------- output

function render(sheet: Sheet, problems: Problem[], verdict: string): string {
  const done = sheet.posts.filter((row) => tied(row)).length;
  const lines = [`${verdict}: ${sheet.posts.length} post(s) listed, ${done} make.fun post(s) answered, ${problems.length} problem(s), ${sheet.posts.reduce((sum, row) => sum + size(row), 0)} bytes of text`, ''];

  sheet.posts.forEach((row, index) => {
    const left = remaining(row).length;
    lines.push(`${index + 1}. ${row.url}`);
    lines.push(`   step ${row.step ?? '?'}, kind ${row.kind ?? '?'}, media ${row.media ? 'yes' : 'no'}`);
    lines.push(`   answers ${row.answers?.url ?? '-'}${row.answers ? `, liked ${row.answers.liked ? 'yes' : 'NO'}` : ''}`);
    lines.push(`   ${(row.words ?? '').split(/\s+/).filter(Boolean).length} words, ${left} left once the refs go, code ${code(row) ?? 'none'}`);
    lines.push('');
  });

  if (foundKeys(problems).length) {
    lines.push('what to fix:');
    for (const problem of problems) lines.push(`  post ${problem.row + 1}: ${problem.why}`);
  }
  return `${lines.join('\n')}\n`;
}

// problems carry the row twice, by number and by address; the render wants the number
function foundKeys(problems: Problem[]): Problem[] {
  return problems.filter((problem) => Number.isInteger(problem.row));
}

function run(): number {
  let sheet: Sheet = { posts: [] };
  const problems: Problem[] = [];
  let unreadable = false;

  try {
    sheet = JSON.parse(readFileSync(join(REPO_DIR, LIST), 'utf8')) as Sheet;
    if (!sheet || !Array.isArray(sheet.posts)) throw new Error('the list form {"posts": [...]} is missing');
    if (!sheet.posts.length) problems.push({ row: 0, slug: LIST, why: 'the list names no post' });
    if (sheet.posts.length > MAX_POSTS) problems.push({ row: MAX_POSTS, slug: LIST, why: `${sheet.posts.length} posts named, ${MAX_POSTS} are read` });
  } catch (err) {
    problems.push({ row: 0, slug: LIST, why: (err as Error).message });
    unreadable = true;
  }

  if (!unreadable) problems.push(...inspectList(sheet), ...clashes(sheet));
  const text = render(sheet, problems, problems.length ? 'NOT READY' : 'READY');

  mkdirSync(OUTPUT_DIR, { recursive: true });
  if (!unreadable) copyFileSync(join(REPO_DIR, LIST), join(OUTPUT_DIR, LIST));
  writeFileSync(join(OUTPUT_DIR, 'check.txt'), text, 'utf8');
  process.stdout.write(text);

  // a list that cannot be read has nothing to hand over; the grader would fail every post of it
  return unreadable ? 1 : 0;
}

process.exitCode = run();
