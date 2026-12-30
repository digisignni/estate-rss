# Graph Report - estate-rss  (2026-12-30)

## Corpus Check
- 13 files · ~8,969 words
- Verdict: corpus is large enough that graph structure adds value.
- Unclassified: 2 file(s) not represented in the graph (top: (none) 1, .jsonc 1)

## Summary
- 141 nodes · 233 edges · 10 communities (6 shown, 4 thin omitted)
- Extraction: 96% EXTRACTED · 4% INFERRED · 0% AMBIGUOUS · INFERRED: 9 edges (avg confidence: 0.85)
- Token cost: 0 input · 0 output

## Graph Freshness
- Built from commit: `bd1aa270`
- Run `git rev-parse HEAD` and compare to check if the graph is stale.
- Run `graphify update .` after code changes (no API cost).

## Community Hubs (Navigation)
- bot.ts
- bot.test.ts
- Instagram
- package.json
- Setup
- compilerOptions
- IgError
- CLAUDE.md
- .claude/CLAUDE.md
- install-tools.sh

## God Nodes (most connected - your core abstractions)
1. `compilerOptions` - 12 edges
2. `Instagram` - 11 edges
3. `tick()` - 10 edges
4. `writeState()` - 9 edges
5. `adminPage()` - 7 edges
6. `enqueue()` - 6 edges
7. `client()` - 6 edges
8. `connect()` - 6 edges
9. `processQueue()` - 6 edges
10. `runJob()` - 6 edges

## Surprising Connections (you probably didn't know these)
- `Incoming` --references--> `Comment`  [EXTRACTED]
  instagram-dm-bot/src/bot.ts → instagram-dm-bot/src/instagram.ts

## Import Cycles
- None detected.

## Communities (10 total, 4 thin omitted)

### Community 0 - "bot.ts"
Cohesion: 0.13
Nodes (26): DAY, enqueue(), Env, fill(), findRule(), Incoming, Job, normalize() (+18 more)

### Community 1 - "bot.test.ts"
Cohesion: 0.09
Nodes (12): addRule(), Answer, auth, Call, calls, dir, env, ME (+4 more)

### Community 2 - "Instagram"
Cohesion: 0.17
Nodes (13): client(), connect(), daily(), poll(), processQueue(), recordError(), runJob(), failed() (+5 more)

### Community 3 - "package.json"
Cohesion: 0.11
Nodes (20): dependencies, hono@^5.0.7, devDependencies, @cloudflare/workers-types@^5.20261227.1, typescript@^7.1.2, wrangler@^4.177.0, engines, node (+12 more)

### Community 4 - "Setup"
Cohesion: 0.12
Nodes (15): 3a. Create the app, 3b. Unified login (new apps), 3c. Instagram login (older apps only), 3d. Give both values to the bot, 3e. Connect the webhook, 3f. Make the app live, Do I need App Review?, Good to know (+7 more)

### Community 5 - "compilerOptions"
Cohesion: 0.14
Nodes (13): compilerOptions, allowImportingTsExtensions, erasableSyntaxOnly, lib, module, moduleResolution, noEmit, noUncheckedIndexedAccess (+5 more)

## Knowledge Gaps
- **4 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `hono` connect `package.json` to `bot.ts`?**
  _High betweenness centrality (0.098) - this node is a cross-community bridge._
- **Should `bot.ts` be split into smaller, more focused modules?**
  _Cohesion score 0.13012477718360071 - nodes in this community are weakly interconnected._
- **Why does `wrangler` connect `package.json` to `bot.test.ts`?**
  _High betweenness centrality (0.068) - this node is a cross-community bridge._
- **Should `bot.test.ts` be split into smaller, more focused modules?**
  _Cohesion score 0.09420289855072464 - nodes in this community are weakly interconnected._
- **Should `package.json` be split into smaller, more focused modules?**
  _Cohesion score 0.11428571428571428 - nodes in this community are weakly interconnected._
- **Should `Setup` be split into smaller, more focused modules?**
  _Cohesion score 0.125 - nodes in this community are weakly interconnected._
- **Should `compilerOptions` be split into smaller, more focused modules?**
  _Cohesion score 0.14285714285714285 - nodes in this community are weakly interconnected._