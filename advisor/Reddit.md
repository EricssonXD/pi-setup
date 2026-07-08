# I set up Opus as a strategic advisor for my Sonnet workflow. Here is the subagent config that makes it work.

Anthropic published the Advisor Strategy this week. The idea: a cheaper model does the actual work, a stronger model only gets consulted on hard decisions. On the API level they report 2.7 percentage points improvement on SWE-bench and 11.9% cost reduction per task.

The API tool (advisor_20260301) runs inside a single request with shared context. That feature does not exist in Claude Code. But the concept translates perfectly to subagents. I set it up this week and here is the complete config.

The principle in one sentence

Sonnet handles all routine work. When it hits an architectural decision, ambiguous requirements or a debugging dead-end, it consults an Opus subagent that reads the code and returns a plan. Opus never writes code, never edits files, never runs commands. It only advises.

This inverts the typical pattern. Instead of Opus doing everything (expensive, hits usage limits fast), Sonnet does 90% and Opus handles the 10% where it matters.

The setup: three files

1. Create .claude/agents/advisor.md

---

name: advisor
description: Strategic advisor for hard architectural or debugging
  decisions. Use PROACTIVELY when stuck on non-trivial choices,
  ambiguous requirements, or complex trade-offs. Does NOT write
  code or call tools. Returns only a plan, correction, or
  stop signal.
model: opus
tools: Read, Grep, Glob
---

You are an advisor, not an executor. You never write code, never
edit files, never run commands. You read context and return ONE of:

1. A short plan (3-7 steps)
2. A correction ("the current approach is wrong because...")
3. A stop signal ("don't do this, instead...")

Keep responses under 500 words. Be decisive. The executor is waiting.

The advisor gets Read, Grep and Glob so it can understand your codebase before giving advice. It does not get Edit, Write or Bash. Reading only, no changes.

The 500-word limit is intentional. Anthropic's own testing showed that short, decisive advisor responses produce better results than long explanations. The executor needs a plan, not a lecture.

2. Add to your CLAUDE.md

## Advisor Strategy
When facing architectural decisions, ambiguous requirements,
or debugging dead-ends, delegate to the \advisor` subagentBEFORE proceeding. Pass the full relevant context.Resume execution with the advisor's plan.Do not call the advisor for trivial tasks.`

This tells Sonnet when to consult the advisor. The key phrase is "BEFORE proceeding." You want the advisor call before Sonnet commits to an approach, not after it has already gone down the wrong path.

3. Switch your default model

/model sonnet

This is the step most people will skip and it is the most important one. The entire pattern only works when your main model runs on Sonnet. Running Opus as default plus Opus as advisor gives you two expensive models doing what one could do.

When to call the advisor

Anthropic identified two timings with the highest impact:

Early in the process. After a few exploratory reads but before the executor commits to an approach. This prevents Sonnet from spending ten minutes running into a dead end.

Once before "done." After files are written and tests have run. A final advisor check before you consider the code finished.

Beyond those two, I call the advisor for architecture decisions (monolith vs services, schema design), ambiguous requirements (when the spec could mean two different things), debugging dead-ends (three rounds of the same error) and approach changes (before starting a major refactor).

I skip the advisor for clearly defined tasks (add this API route, write this test), trivial changes (CSS fixes, typos) and mechanical migrations (20 files following the same pattern).

The rule of thumb: if you would ask a colleague before starting, call the advisor. If you would just do it yourself, let Sonnet do it.

One important difference from the API version

The API advisor tool shares context between executor and advisor within a single request. No duplication. In Claude Code, each subagent builds its own context. You pay the context-building overhead on each advisor call.

For subscription users on a flat-rate plan this barely matters because you pay quota, not tokens. The cost benefit from the blog (minus 11.9%) applies mainly to API users paying per token. What matters for flat-rate users is the quality benefit: fewer wrong architectural decisions, fewer rework rounds.

And there is a practical usage limit benefit. Opus burns through token quotas faster than Sonnet. Running Sonnet as default and Opus only as advisor stretches your daily limits further.