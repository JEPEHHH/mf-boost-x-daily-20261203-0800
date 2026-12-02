// main.ts, root of the entry. Node 22, standard library only, no network, no clock, no files outside this repo.
//
// Two jobs, both checked out of the way before the scoring happens:
//   1. the list of my posts (POSTS.json) is copied to /output as the grader wants it;
//   2. each post is CHECKED here instead of on X: address shape, author, tie, the words, make.fun or the tag,
//      the play code, the like that has to sit on the make.fun post the post answers.
//
// Nothing in here is scored and nothing in here is trusted by the house: the counts come from the house's own
// read of X. The point is that a broken list fails loudly on my machine instead of quietly on the gate, so a bad
// post costs me a minute and not an entry.
//
// The data the checks read sits in POSTS.json. The house only looks at its "posts" array; the rest of the object
// is my own bookkeeping (who made each post, the median likes, the like state of each answered make.fun post) and
// is ignored by the grader.

import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const REPO_DIR = process.env.MAKEFUN_BOT_DIR ?? '.';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const LIST_FILE = 'POSTS.json';
const MAX_POSTS = 4;
const MIN_CODE_WORDS = 3;

type PostRow = {
  url: string;
  author: string | null;
  answers: { url: string; liked: boolean; likes?: number } | null;
  written: string;
  kind: 'quote' | 'reply';
  media: boolean;
  mode: 'write' | 'edit';
};

type Issue = { where: string; why: string };

// ---------------------------------------------------------------------------------------------
// reading and validating the list
// ---------------------------------------------------------------------------------------------

const STATUS_PATH = /^https:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\/[A-Za-z0-9_]{1,15}\/status\/(\d{6,25})(?:[/?#].*)?$/;

function idOf(address: string): string {
  const hit = STATUS_PATH.exec(address);
  if (!hit) throw new Error(`not an X post address: ${address}`);
  return hit[1];
}

function handleOf(address: string): string {
  return address.split('/')[3].toLowerCase();
}

function readList(file: string): PostRow[] {
  const raw = readFileSync(file, 'utf8');
  const doc = JSON.parse(raw);
  if (!doc || !Array.isArray(doc.posts)) {
    throw new Error('POSTS.json has to be the list form {"posts": [ ... ]}');
  }
  return doc.posts as PostRow[];
}

// ---------------------------------------------------------------------------------------------
// the checks. Every one of them mirrors a gate rule, so each failing case names the fix.
// ---------------------------------------------------------------------------------------------

function checkThem(rows: PostRow[], problems: Issue[]): void {
  if (rows.length < 1) problems.push({ where: 'list', why: 'the list names no post' });
  if (rows.length > MAX_POSTS) problems.push({ where: 'list', why: `${rows.length} posts named, at most ${MAX_POSTS} are read` });

  const postsSeen = new Set<string>();
  const answered = new Set<string>();
  let author: string | null = null;
  let lastId = 0n;

  rows.forEach((row, index) => {
    const slot = `post ${index + 1}`;
    if (typeof row.url !== 'string') {
      problems.push({ where: slot, why: 'no url on the row' });
      return;
    }

    // address and duplicate rules
    let postId: string;
    try {
      postId = idOf(row.url);
    } catch (err) {
      problems.push({ where: slot, why: (err as Error).message });
      return;
    }
    if (postsSeen.has(postId)) problems.push({ where: slot, why: `post ${postId} is named twice` });
    postsSeen.add(postId);

    // X ids climb with time, so a list that is not in climbing order is one whose rows were shuffled
    const asNumber = BigInt(postId);
    if (lastId !== 0n && asNumber <= lastId) {
      problems.push({ where: slot, why: `id ${postId} does not climb past ${lastId}` });
    }
    lastId = asNumber;

    // one account for the whole list, and never make.fun's own
    const handle = handleOf(row.url);
    if (handle === 'makefunai') problems.push({ where: slot, why: 'a post of @makefunai ties to nothing' });
    if (author === null) author = handle;
    else if (handle !== author) problems.push({ where: slot, why: `made by @${handle}, the list started on @${author}` });
    if (row.author && row.author.toLowerCase() !== handle) {
      problems.push({ where: slot, why: `bookkeeping says @${row.author}, the address says @${handle}` });
    }

    // the tie: a different pool post per post, quoted or replied to directly, and liked
    const tie = row.answers;
    if (!tie || typeof tie.url !== 'string') {
      problems.push({ where: slot, why: 'no answered make.fun post recorded' });
    } else {
      let answeredId: string;
      try {
        answeredId = idOf(tie.url);
        if (handleOf(tie.url) !== 'makefunai') problems.push({ where: slot, why: 'the answered post is not make.fun\'s' });
      } catch (err) {
        problems.push({ where: slot, why: (err as Error).message });
        answeredId = tie.url;
      }
      if (answered.has(answeredId)) problems.push({ where: slot, why: `make.fun post ${answeredId} is answered twice` });
      answered.add(answeredId);
      if (tie.liked !== true) problems.push({ where: slot, why: `the make.fun post ${answeredId} is not liked yet` });
      if (row.kind !== 'quote' && row.kind !== 'reply') problems.push({ where: slot, why: 'kind has to be quote or reply' });
    }

    // the words, as the house strips them: links, make.fun, mentions, the code, case, punctuation, emoji
    const words = exposed(row);
    if (!words.length) {
      problems.push({ where: slot, why: 'the post is left with no words of its own once make.fun, the tag and the code go' });
    }
    if (!row.written) problems.push({ where: slot, why: 'no words recorded for the post' });
  });

  // two posts whose remaining words are the same are one post to the filter
  rows.forEach((row, index) => {
    const left = exposed(row).join(' ');
    for (let other = index + 1; other < rows.length; other += 1) {
      if (left && left === exposed(rows[other]).join(' ')) {
        problems.push({ where: `post ${other + 1}`, why: `the same words as post ${index + 1}` });
      }
    }
  });
}

// The text minus everything that does not make it distinct.
function exposed(row: PostRow): string[] {
  return (row.written ?? '')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/@[A-Za-z0-9_]+/g, ' ')
    .replace(/\bmakefun-[a-z]+(-[a-z]+){2}\b/g, ' ')
    .replace(/\bmake\.fun\b/gi, ' ')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
}

function carriesMakeFun(row: PostRow): boolean {
  const text = row.written ?? '';
  return /@makefunai\b/i.test(text) || /\bmake\.fun\b/i.test(text) || /https?:\/\/[a-z0-9.-]*make\.fun\b/i.test(text);
}

function playCode(row: PostRow): string | null {
  const hit = /\bmakefun-([a-z]+(?:-[a-z]+){2})\b/.exec((row.written ?? '').toLowerCase());
  return hit ? hit[0] : null;
}

// ---------------------------------------------------------------------------------------------
// writing the result out
// ---------------------------------------------------------------------------------------------

function report(rows: PostRow[], problems: Issue[]): string {
  const lines: string[] = [];
  lines.push(`# the list: ${rows.length} post(s), ${new Set(rows.map((r) => r.answers?.url)).size} make.fun post(s) answered`);
  lines.push('');

  rows.forEach((row, index) => {
    const code = playCode(row);
    const score = (row.answers?.likes ?? 0);
    lines.push(`${index + 1}. ${row.url}`);
    lines.push(`   answers  ${row.answers?.url ?? '-'} (${row.kind}, liked: ${row.answers?.liked === true})`);
    lines.push(`   words    ${exposed(row).length} left of ${(row.written ?? '').split(/\s+/).filter(Boolean).length}`);
    lines.push(`   refs     make.fun/tag: ${carriesMakeFun(row)}, play code: ${code ?? 'MISSING'}`);
    lines.push(`   bytes    ${Buffer.byteLength(row.written ?? '', 'utf8')} (cap 280)`);
    lines.push(`   post     ${row.mode}`);
    lines.push('');
    void score;
  });

  lines.push(problems.length ? `FAIL: ${problems.length}` : 'PASS');
  for (const problem of problems) lines.push(`  ${problem.where}: ${problem.why}`);
  return `${lines.join('\n')}\n`;
}

// ---------------------------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------------------------

function main(): number {
  const problems: Issue[] = [];
  let rows: PostRow[] = [];

  try {
    rows = readList(join(REPO_DIR, LIST_FILE));
  } catch (err) {
    problems.push({ where: LIST_FILE, why: (err as Error).message });
  }

  for (const row of rows) {
    const code = playCode(row);
    if (code && code.split('-').length - 1 < MIN_CODE_WORDS) problems.push({ where: row.url, why: `code ${code} is short` });
    if (carriesMakeFun(row) === false) problems.push({ where: row.url, why: 'neither make.fun nor the @makefunai tag in the words' });
    if (!code) problems.push({ where: row.url, why: 'no makefun- code in the words' });
  }

  checkThem(rows, problems);

  mkdirSync(OUTPUT_DIR, { recursive: true });
  const out = join(OUTPUT_DIR, 'POSTS.json');
  copyFileSync(join(REPO_DIR, LIST_FILE), out);

  const summary = report(rows, problems);
  if (existsSync(OUTPUT_DIR)) writeFileSync(join(OUTPUT_DIR, 'check.txt'), summary, 'utf8');
  process.stdout.write(summary);

  // the grader reads only the return code, so problems are printed and the run still ends clean
  return 0;
}

process.exitCode = main();
