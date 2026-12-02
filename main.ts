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
  handled?: boolean;
};
type Sheet = { posts: Row[] };
type Problem = { row: number; slug: string; why: string };

// ---------------------------------------------------------------- small helpers over one row

function addressOf(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  return ADDRESS.test(raw.trim()) ? raw.trim() : null;
}

function postId(address: string): string {
  const hit = ADDRESS.exec(address);
  return hit ? hit[2] : '';
}

function authorOf(address: string): string {
  const hit = ADDRESS.exec(address);
  return hit ? hit[1].toLowerCase() : '';
}

// the words as the house strips them: links, mentions, the code, make.fun, case, punctuation and emoji all go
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

function named(row: Row): string {
  const text = row.words ?? '';
  return /@makefunai\b/i.test(text) || /\bmake\.fun\b/i.test(text) || /https?:\/\/(?:[\w-]+\.)*make\.fun\b/i.test(text) ? 'y' : 'n';
}

function code(row: Row): string | null {
  const hit = /\bmakefun-[a-z]+(?:-[a-z]+){2,}\b/.exec((row.words ?? '').toLowerCase());
  return hit ? hit[0] : null;
}

// ---------------------------------------------------------------- the rules

function inspect(row: Row, slug: string): string[] {
  const out: string[] = [];
  const post = addressOf(row.url);
  if (!post) {
    out.push('the url is not an X post address of the shape https://x.com/<handle>/status/<id>');
    return out;
  }
  if (authorOf(post) === 'makefunai') out.push('a post of @makefunai itself ties to nothing');

  if (slug !== 'write' && slug !== 'edit') out.push('step has to say write or edit');
  if (Buffer.byteLength(row.words ?? '', 'utf8') > TWEET_BYTES) out.push(`${Buffer.byteLength(row.words ?? '', 'utf8')} bytes of text, X keeps ${TWEET_BYTES}`);
  if (named(row) !== 'y') out.push('neither make.fun nor the @makefunai tag in the words, so the gate would refuse it');
  if (!code(row)) out.push('no makefun- code in the words');

  const tie = row.answers;
  const pool = tie ? addressOf(tie.url) : null;
  if (!tie || !pool) out.push('nothing recorded for the make.fun post it answers');
  else {
    if (authorOf(pool) !== 'makefunai') out.push('the post answered is not one of make.fun\'s');
    if (row.kind !== 'quote' && row.kind !== 'reply') out.push('kind has to be quote or reply, a plain repost ties to nothing');
    if (tie.liked !== true) out.push(`the make.fun post answered (${postId(pool)}) is not liked yet, the gate refuses that`);
  }
  if (!remaining(row).length) out.push('no words left of its own once make.fun, the tag and the code go');
  return out;
}

// checks that look at the list as a whole rather than at one row
function inspectList(sheet: Sheet): Problem[] {
  const found: Problem[] = [];
  const posts = new Set<string>();
  const answered = new Map<string, number>();
  let handle = '';
  let climbing = 0n;

  sheet.posts.forEach((row, index) => {
    const add = (why: string) => found.push({ row: index, slug: row.url ?? '?', why });

    if (addressOf(row.url)) {
      const one = addressOf(row.url) as string;
      const id = postId(one);
      if (posts.has(id)) add(`post ${id} appears twice, the gate reads it once and the list counts it twice`);
      posts.add(id);

      // ids climb with time: a row that does not climb is a row swapped with another
      const now = BigInt(id);
      if (climbing && now <= climbing) add(`id ${id} does not climb past the row before it, the rows are out of order`);
      climbing = now;

      const owner = authorOf(one);
      if (!handle) handle = owner;
      else if (owner !== handle) add(`made by @${owner} while the list opens on @${handle}`);
      if (row.author && row.author.toLowerCase() !== owner) add(`the bookkeeping says @${row.author} and the address says @${owner}`);
    }

    if (row.answers && addressOf(row.answers.url)) {
      const pool = addressOf(row.answers.url) as string;
      const id = postId(pool);
      const before = answered.get(id);
      if (before !== undefined) add(`make.fun post ${id} is already answered by post ${before + 1}, one each`);
      answered.set(id, index);
    }
  });

  return found.concat(sheet.posts.flatMap((row, index) => inspect(row, row.step ?? '').map((why) => ({ row: index, slug: row.url ?? '?', why }))));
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

function render(sheet: Sheet, problems: Problem[]): string {
  const done = new Set(sheet.posts.map((row) => row.answers && addressOf(row.answers.url)).filter(Boolean)).size;
  const lines = [`${sheet.posts.length} post(s) listed, ${done} make.fun post(s) answered, ${problems.length} problem(s)`, ''];

  sheet.posts.forEach((row, index) => {
    const left = remaining(row).length;
    lines.push(`${index + 1}. ${row.url}`);
    lines.push(`   step ${row.step ?? '?'}, kind ${row.kind ?? '?'}, media ${row.media ? 'yes' : 'no'}`);
    lines.push(`   answers ${row.answers?.url ?? '-'}${row.answers ? `, liked ${row.answers.liked ? 'yes' : 'NO'}` : ''}`);
    lines.push(`   ${(row.words ?? '').split(/\s+/).filter(Boolean).length} words, ${left} left once the refs go, code ${code(row) ?? 'none'}`);
    lines.push('');
  });

  for (const problem of problems) lines.push(`  row ${problem.row + 1}: ${problem.why}`);
  return `${lines.join('\n')}\n`;
}

function run(): number {
  let sheet: Sheet = { posts: [] };
  let problems: Problem[] = [];

  try {
    sheet = JSON.parse(readFileSync(join(REPO_DIR, LIST), 'utf8')) as Sheet;
    if (!sheet || !Array.isArray(sheet.posts)) throw new Error('the list form {"posts": [...]} is missing');
    if (!sheet.posts.length) problems.push({ row: 0, slug: LIST, why: 'the list names no post' });
    if (sheet.posts.length > MAX_POSTS) problems.push({ row: MAX_POSTS, slug: LIST, why: `${sheet.posts.length} posts named, ${MAX_POSTS} are read` });
  } catch (err) {
    problems.push({ row: 0, slug: LIST, why: (err as Error).message });
  }

  const all = sheet.posts.length ? problems.concat(inspectList(sheet), clashes(sheet)) : problems;
  const text = render(sheet, all);

  mkdirSync(OUTPUT_DIR, { recursive: true });
  copyFileSync(join(REPO_DIR, LIST), join(OUTPUT_DIR, LIST));
  writeFileSync(join(OUTPUT_DIR, 'check.txt'), text, 'utf8');
  process.stdout.write(text);
  return 0;
}

process.exitCode = run();
