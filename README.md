# boost-x-daily-20261203-0800

Entry for make.fun's bounty "Boost make.fun's newest posts on X": a small Node 22 script that takes the list of
my posts and checks every rule the gate enforces before the house ever sees it, then hands the list to `/output`.

The work of the entry is not the code. It is four posts on X, each a quote of or a direct reply to a different
recent post of [@makefunai](https://x.com/makefunai), each in words of its own, each carrying make.fun or the
@makefunai tag and my play code, plus my like on every make.fun post a post answers. Reposts, quotes and likes
behind those posts are the score; the code only makes sure the list cannot fail a gate rule by accident.

## What `main.ts` does

- reads `POSTS.json` from the repository root;
- runs the gate rules over every row: address shape, one X account across the list, never @makefunai's own post,
  an addressed and liked make.fun post per row (quote or direct reply, one make.fun post each), make.fun or the
  tag in the post's own words, a `makefun-` play code, no two rows whose remaining words are the same, and the
  280 byte cap;
- copies `POSTS.json` unchanged to `/output/POSTS.json` and writes the report to `/output/check.txt`.

The house reads `POSTS.json` from the repository and the counts from X. Nothing `main.ts` writes is scored, and a
problem found is printed without failing the run: the grader wants exit code 0, twice, with the same bytes.

Standard library only. No install, no network, no clock, no files outside the repository.

## Running it

    mkdir -p out && MAKEFUN_BOT_DIR=. MAKEFUN_OUTPUT_DIR=out node main.ts

`MAKEFUN_OUTPUT_DIR` defaults to `/output` and `MAKEFUN_BOT_DIR` to the working directory, which is how the grader
starts it. A pass reads `0 problem(s)`; a fail names each row and the fix.

## POSTS.json

The gate reads the `posts` array only. Each row keeps its own bookkeeping beside it so the check has something to
judge:

    {"posts": [{
      "url": "https://x.com/<me>/status/<id>",
      "author": "<me>",
      "kind": "quote",
      "answers": {"url": "https://x.com/makefunai/status/<id>", "liked": true},
      "words": "<the post, word for word>",
      "step": "write",
      "media": false
    }]}

`step` says whether the words came out of one write or out of a later edit. A reply needs the make.fun or the tag
written in its own text: X's "Replying to @makefunai" line is not the reply's text.

## Layout

    main.ts        the checker and the copy
    POSTS.json     the list, with its bookkeeping
    LICENSE        MIT, 2026, jepehhh
    RULES.txt      the bounty's rules as the kit handed them out
    competition.yaml, kit.json, harness/, starter/, cli instructions
