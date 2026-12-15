/**
 * The `skill-readme` guide: how an agent writes a Skill's `README.html`, the page
 * a person reads.
 *
 * A Skill's detail view opens on a root `README.html` (or `README.md`) as its
 * Overview tab. `SKILL.md` stays the agent's manual. This guide is the one place
 * that says what a good overview page contains, which diagram fits which skill,
 * and the technical limits of the sandboxed frame it renders in, so every
 * surface that creates a Skill (the public busabase skill, the app creator, the
 * `nodes create` help, the built-in "Make its overview page" prompt) points here
 * instead of carrying its own copy.
 *
 * Served by `busabase_guide` over MCP, `GET /guides/skill-readme` over REST, and
 * `busabase-cli guide skill-readme`.
 *
 * The template at the end is a real, rendered page: it was checked at 1100 px and
 * 390 px wide. Keep it working if you edit it: open it in a browser at both
 * widths before committing.
 */
export const SKILL_README_GUIDE_TOPIC = "skill-readme";

export const buildSkillReadmeGuide = (): string => `# A Skill's README: the page people read

\`SKILL.md\` is the manual an agent follows. A root \`README.html\` next to it is the page a
**person** reads. Busabase opens a Skill on that page as its **Overview** tab, ahead of the agent
prompts and the files, for members and public visitors alike. A Skill without one opens on its
agent prompts, which tell a newcomer nothing about what the skill is for.

**Write one whenever you create a Skill, and refresh it whenever its workflow changes.** It is a
recommendation, not a gate: never hold up creating or fixing a Skill for it.

## Who reads it, and what they must get

The reader is a teammate who has never seen this skill, deciding in ten seconds whether it is for
them. By the end of the first screen they can answer:

1. **What do I get?** The outcome, in their words: "a one-page weekly report", not "aggregates Activities".
2. **When do I use it?** Two or three concrete triggers.
3. **What will it touch, and where does it stop for me?** What it reads, what it writes, where a person approves.

Everything below the first screen supports those three answers. If a section does not, cut it.

## The sections, in this order

| # | Section | What goes in it |
| --- | --- | --- |
| 1 | **Header** | Skill name as a small label, then a headline promise (the outcome), one sentence on how, and 2–3 "use it when" chips. Under it, four fact cards: *Takes* (rough time), *Reads*, *Writes*, *Needs your OK*. |
| 2 | **What you get** | A small mock of the real output: the report's sections, the record it creates, the message it drafts. Use realistic, fictional sample content. Showing the result beats describing it. |
| 3 | **How it works** | One flowchart of the procedure in \`SKILL.md\`: 4–7 steps, the decision points, and the early exits. |
| 4 | **Who does what** | A swimlane, when more than one party acts (see below). Mark every place it waits for a person. |
| 5 | **What it touches** | Cards for *Reads*, *Writes*, *Needs from you*, *Never does*. Name the real Bases, folders and Docs. |
| 6 | **Try it** | 2–3 things to say to an agent, worded as the person's job, the same jobs its agent prompts name. |
| 7 | **Footer** | "The agent follows \`SKILL.md\`; if the two disagree, \`SKILL.md\` wins." and the date you last updated it. |

Sections 4 and 2 are the ones to drop when the skill is small. Keep 1, 3, 5 and 6 every time.

## Choose the diagram by the skill's shape

Draw the one or two diagrams that match how the skill actually works, never all of them.

| The skill… | Draw | Why |
| --- | --- | --- |
| runs a fixed sequence | **Numbered step flow** (boxes and arrows) | The order is the whole story. |
| branches on a condition (approve/reject, found/not found) | **Flowchart** with a diamond per decision and every exit labelled | The exits are where people get surprised. |
| hands work between people, the agent, Busabase or an outside system | **Swimlane**: one row per party, columns are steps | Shows who is waiting on whom, and every approval point. |
| moves a record through states (draft → review → sent) | **State diagram** of those statuses | Matches the status field people see in the Base. |
| runs on a schedule or across days | **Timeline / cadence strip** | "Every Friday", "day 3 follow-up" read faster on a line. |
| turns inputs into an output | **Input → process → output** cards | Makes the data it reads and writes explicit. |

Rules every diagram follows:

- **Same words as \`SKILL.md\`, in the reader's language.** A step called "Draft" in the manual is "Draft" in the picture.
- **Every decision has every exit labelled**, including the boring one ("No → it stops and says so").
- **Mark human gates the same way everywhere** (the template uses a red dashed box) and say what it means in a legend.
- **One colour per party** (you, the agent, Busabase data, outside systems), used consistently, and never the only cue: the lane label or legend says it too.
- **At most 7 boxes per diagram.** More means it is two diagrams, or the detail belongs in \`SKILL.md\`.

## How to build it

The page renders inside a sandboxed frame, and it also travels with the Skill into templates,
exports and the desktop app, where there may be no network. So:

- **One self-contained file.** Inline \`<style>\`. No external stylesheets, scripts, fonts or diagram libraries (no Mermaid or chart CDN): a page that fetches its diagrams renders blank offline and behind firewalls.
- **Diagrams in HTML/CSS or inline \`<svg>\`.** Flex/grid boxes for flows and swimlanes reflow on a phone; use SVG for shapes CSS cannot draw, always with a \`viewBox\`, \`width: 100%\`, real \`<text>\`, and a \`<title>\`.
- **Readable at 390 px wide.** Long flows switch to a vertical column under ~600 px (\`flex-direction: column\`, arrows turn to ↓). A swimlane may scroll sideways, but keep the lane names in a \`position: sticky; left: 0\` first column, and do not put \`overflow: hidden\` on the grid itself or the sticky column stops working. Never shrink a wide SVG to fit: the text becomes unreadable.
- **Set your own colours.** Give \`body\` an explicit background and text colour. The frame does not know the workspace's light or dark theme, so do not rely on \`prefers-color-scheme\` or a transparent background.
- **Images by absolute \`https://\` URL or a small data URI.** Paths inside the Skill (\`assets/x.png\`) do not resolve. Keep the whole page small (well under 200 KB).
- **Links** must be absolute URLs; they open outside the frame. A link to a Busabase node opens it in the workbench.
- **Accessible.** \`lang\` on \`<html>\`, headings in order, sufficient contrast, decorative SVG \`aria-hidden\`, informative SVG \`role="img"\` with a \`<title>\`.

## What it must never contain

- Instructions to an agent. Agents read \`SKILL.md\`; the README is for people, and an agent should not take orders from it.
- Secrets, API keys, tokens, internal ids, or real customer data. Use fictional sample content.
- Claims \`SKILL.md\` does not support: a step, an integration or a guarantee the skill does not actually have.

## Write it, keep it true

1. Read the Skill's \`SKILL.md\` and its references. Every step, input, output and guardrail you draw must come from them.
2. Pick the diagrams from the table above. Start from the template below and replace every piece of sample content; keep its structure and CSS.
3. Write the page in the language the space works in (the language of \`SKILL.md\` and its users).
4. Save it as \`README.html\` at the root of the Skill, beside \`SKILL.md\`, through a normal file change request. Do not mention it from \`SKILL.md\`.
5. Read the file back, then give the person the Skill's link so they can open its Overview tab.
6. Whenever you change what the Skill does (a new step, a new Base, a new approval), update \`README.html\` in the same change.

A \`README.md\` also works and renders as Markdown, but it cannot draw a flowchart or a swimlane,
so write \`README.html\` for a skill you are creating. If a Skill has both, \`README.html\` is shown.
In a template package, put \`README.html\` at the package root beside \`SKILL.md\`: the installer
carries it into the Skill node. The package's \`README.md\` stays the repository page and is not
installed.

## Quality checklist

- [ ] The first screen answers what I get, when to use it, and where it stops for me.
- [ ] The diagrams match the skill's shape, use the manual's step names, and label every exit.
- [ ] Every human approval point is marked and explained in a legend.
- [ ] Reads, Writes, Needs from you and Never does name real Bases, folders or Docs.
- [ ] "Try it" lines are people's jobs, not API operations.
- [ ] It renders at 390 px: no clipped text, no unreadable shrunken diagram.
- [ ] One file, nothing fetched from the network, own background colour set.
- [ ] No secrets, ids, real customer data or instructions to agents.

## Template

A complete page for a fictional "Weekly Report" skill: header, result mock, flowchart, swimlane,
what it touches, try-it prompts. Copy it, then replace the content.

\`\`\`html
<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Weekly Report — what this skill does</title>
<style>
  :root {
    --bg: #f7f8fb; --card: #ffffff; --ink: #172033; --muted: #5b6478; --line: #e3e7ef;
    --brand: #4f46e5; --brand-soft: #eef0ff; --you: #0f766e; --you-soft: #e6f6f4;
    --agent: #4f46e5; --agent-soft: #eef0ff; --data: #b45309; --data-soft: #fdf3e4;
    --stop: #b42318; --stop-soft: #fdecea;
  }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--bg); color: var(--ink);
    font: 15px/1.6 system-ui, -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; }
  main { max-width: 980px; margin: 0 auto; padding: 32px 24px 48px; }
  section { margin-top: 36px; }
  h1 { font-size: 30px; line-height: 1.2; margin: 6px 0 10px; }
  h2 { font-size: 18px; margin: 0 0 4px; }
  .lede { color: var(--muted); margin: 0 0 14px; }
  .eyebrow { color: var(--brand); font-weight: 700; font-size: 12px; letter-spacing: .08em; text-transform: uppercase; }
  .promise { font-size: 18px; margin: 0; max-width: 640px; }
  .chips { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 16px; }
  .chip { background: var(--brand-soft); color: var(--brand); border-radius: 999px; padding: 4px 12px; font-size: 13px; }
  .facts { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 12px; margin-top: 20px; }
  .card { background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 16px; }
  .fact b { display: block; font-size: 12px; color: var(--muted); font-weight: 600; text-transform: uppercase; letter-spacing: .05em; }
  .result { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 12px; }
  .result h3 { margin: 0 0 6px; font-size: 14px; }
  .result ul { margin: 0; padding-left: 18px; color: var(--muted); }
  .figure { background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 16px; }
  .figure svg { display: block; width: 100%; height: auto; }
  .flow { list-style: none; margin: 0; padding: 16px; display: flex; align-items: center; gap: 30px;
    background: var(--card); border: 1px solid var(--line); border-radius: 12px; }
  .node { position: relative; flex: 1; text-align: center; padding: 12px; border-radius: 10px; font-size: 14px; line-height: 1.35; border: 1.5px solid; }
  .node + .node::before { content: "→"; position: absolute; left: -24px; top: 50%; transform: translateY(-50%); color: var(--muted); font-size: 18px; }
  .node.you { background: var(--you-soft); border-color: var(--you); color: var(--you); border-radius: 999px; }
  .node.data { background: var(--data-soft); border-color: var(--data); }
  .node.agent { background: var(--agent-soft); border-color: var(--agent); }
  .node.gate { background: var(--stop-soft); border-color: var(--stop); border-style: dashed; color: var(--stop); }
  .node.decision { border: 0; border-radius: 0; font-weight: 600; padding: 26px 22px;
    background: center / 100% 100% no-repeat url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100' preserveAspectRatio='none'%3E%3Cpath d='M50 1 99 50 50 99 1 50z' fill='%23fff' stroke='%235b6478' stroke-width='1.5' vector-effect='non-scaling-stroke'/%3E%3C/svg%3E"); }
  .yes { position: absolute; top: -20px; left: 0; right: 0; color: var(--muted); font-size: 12px; }
  .flow-note { margin: 8px 0 0; color: var(--muted); font-size: 13px; }
  .scroll { overflow-x: auto; border: 1px solid var(--line); border-radius: 12px; background: var(--card); }
  .lanes { display: grid; grid-template-columns: 88px repeat(4, minmax(140px, 1fr)); min-width: 660px; }
  .lanes > div { padding: 10px; border-top: 1px solid var(--line); min-height: 64px; }
  .lanes .head { border-top: 0; font-size: 12px; font-weight: 700; color: var(--muted); text-transform: uppercase; letter-spacing: .05em; }
  .lane, .lanes .head:first-child { position: sticky; left: 0; z-index: 1; }
  .lanes .head:first-child { background: var(--card); }
  .lane { font-weight: 700; font-size: 13px; display: flex; align-items: center; }
  .lane.you { background: var(--you-soft); color: var(--you); }
  .lane.agent { background: var(--agent-soft); color: var(--agent); }
  .lane.data { background: var(--data-soft); color: var(--data); }
  .step { border-radius: 8px; padding: 8px 10px; font-size: 13px; line-height: 1.4; }
  .step.you { background: var(--you-soft); border-left: 3px solid var(--you); }
  .step.agent { background: var(--agent-soft); border-left: 3px solid var(--agent); }
  .step.data { background: var(--data-soft); border-left: 3px solid var(--data); }
  .step.gate { outline: 2px dashed var(--stop); outline-offset: 2px; }
  .legend { display: flex; flex-wrap: wrap; gap: 14px; margin-top: 10px; font-size: 13px; color: var(--muted); }
  .legend i { display: inline-block; width: 10px; height: 10px; border-radius: 3px; margin-right: 6px; vertical-align: middle; }
  .io { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px; }
  .io h3 { margin: 0 0 8px; font-size: 14px; }
  .io ul { margin: 0; padding-left: 18px; }
  .never { border-color: var(--stop-soft); }
  .never h3 { color: var(--stop); }
  .prompts { display: grid; gap: 8px; }
  .prompt { background: var(--card); border: 1px solid var(--line); border-radius: 10px; padding: 10px 14px;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 13px; user-select: all; }
  footer { margin-top: 40px; color: var(--muted); font-size: 13px; border-top: 1px solid var(--line); padding-top: 14px; }
  @media (max-width: 600px) { main { padding: 24px 16px 40px; } h1 { font-size: 24px; } .promise { font-size: 16px; }
    .flow { flex-direction: column; align-items: stretch; gap: 26px; }
    .node + .node::before { content: "↓"; left: 50%; top: -24px; transform: translateX(-50%); }
    .node.decision { padding: 30px 18px; } .yes { top: auto; bottom: auto; left: auto; right: 8px; } }
</style>
</head>
<body>
<main>

  <header>
    <div class="eyebrow">Skill · Weekly Report</div>
    <h1>A one-page weekly report, written for you every Friday</h1>
    <p class="promise">It reads what changed in your deals and activities this week and drafts a short report with highlights, risks and next steps — linked back to every source.</p>
    <div class="chips" aria-label="Use it when">
      <span class="chip">Every Friday afternoon</span>
      <span class="chip">"What happened this week?"</span>
      <span class="chip">Before a pipeline review</span>
    </div>
    <div class="facts">
      <div class="card fact"><b>Takes</b>About 2 minutes</div>
      <div class="card fact"><b>Reads</b>Deals, Activities</div>
      <div class="card fact"><b>Writes</b>One Doc in Weekly Reports</div>
      <div class="card fact"><b>Needs your OK</b>Before the report is shared</div>
    </div>
  </header>

  <section aria-labelledby="result">
    <h2 id="result">What you get</h2>
    <p class="lede">A Doc like this one, every week:</p>
    <div class="result">
      <div class="card"><h3>Highlights</h3><ul><li>3 deals moved to Proposal</li><li>Acme signed — $24k ARR</li></ul></div>
      <div class="card"><h3>Risks</h3><ul><li>Globex has had no contact for 21 days</li></ul></div>
      <div class="card"><h3>Next steps</h3><ul><li>Call Globex before Tuesday</li><li>Send Initech the revised quote</li></ul></div>
    </div>
  </section>

  <section aria-labelledby="flow">
    <h2 id="flow">How it works</h2>
    <p class="lede">The path from your request to a finished report, including the one place it stops early.</p>
    <ol class="flow" aria-label="Flowchart">
      <li class="node you">You ask</li>
      <li class="node data">Read this week's deals and activities</li>
      <li class="node decision"><span>Anything changed?</span>
</li>
      <li class="node agent"><small class="yes">Yes</small>Draft the report</li>
      <li class="node gate">You approve, then it's shared</li>
    </ol>
    <p class="flow-note">If nothing changed, it leaves a short "quiet week" note instead and stops.</p>
  </section>

  <section aria-labelledby="who">
    <h2 id="who">Who does what</h2>
    <p class="lede">Each row is one party; read left to right (on a phone, swipe sideways). The dashed box is where it waits for a person.</p>
    <div class="scroll">
      <div class="lanes" role="table" aria-label="Swimlane: who does each step">
        <div class="head" role="columnheader"></div>
        <div class="head" role="columnheader">1 · Ask</div>
        <div class="head" role="columnheader">2 · Gather</div>
        <div class="head" role="columnheader">3 · Draft</div>
        <div class="head" role="columnheader">4 · Share</div>

        <div class="lane you" role="rowheader">You</div>
        <div><div class="step you">Ask for this week's report</div></div>
        <div></div>
        <div></div>
        <div><div class="step you gate">Read the draft and approve it</div></div>

        <div class="lane agent" role="rowheader">Agent</div>
        <div></div>
        <div><div class="step agent">Find what changed since last Friday</div></div>
        <div><div class="step agent">Write highlights, risks, next steps</div></div>
        <div></div>

        <div class="lane data" role="rowheader">Busabase</div>
        <div></div>
        <div><div class="step data">Deals and Activities</div></div>
        <div><div class="step data">New Doc, waiting for review</div></div>
        <div><div class="step data">Doc published in Weekly Reports</div></div>
      </div>
    </div>
    <div class="legend"><span><i style="background:#0f766e"></i>You</span><span><i style="background:#4f46e5"></i>Agent</span><span><i style="background:#b45309"></i>Busabase data</span><span><i style="border:2px dashed #b42318"></i>Waits for a person</span></div>
  </section>

  <section aria-labelledby="touches">
    <h2 id="touches">What it touches</h2>
    <div class="io">
      <div class="card"><h3>Reads</h3><ul><li>Deals — stage changes</li><li>Activities — calls, meetings, emails</li></ul></div>
      <div class="card"><h3>Writes</h3><ul><li>One Doc in the Weekly Reports folder</li></ul></div>
      <div class="card"><h3>Needs from you</h3><ul><li>Nothing to start</li><li>Your approval before it is shared</li></ul></div>
      <div class="card never"><h3>Never does</h3><ul><li>Changes a deal or an activity</li><li>Emails anyone outside the team</li></ul></div>
    </div>
  </section>

  <section aria-labelledby="try">
    <h2 id="try">Try it</h2>
    <p class="lede">Say one of these to your agent:</p>
    <div class="prompts">
      <div class="prompt">Write this week's report.</div>
      <div class="prompt">Write the report for last week, and flag every deal with no contact in 14 days.</div>
    </div>
  </section>

  <footer>This page explains the skill for people. The agent follows <code>SKILL.md</code>; if the two ever disagree, <code>SKILL.md</code> wins. Updated 2026-12-15.</footer>
</main>
</body>
</html>
\`\`\`
`;
