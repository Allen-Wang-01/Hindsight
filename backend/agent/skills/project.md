---
name: project
description: Load before setting up a project goal (building, writing or shipping something) or reviewing one.
goal_type: project
---
PROJECT GOALS

A project goal is about a deliverable: something that exists when the project is done. Many users have their own way of running a project (a board, a weekly plan, only logging decisions). This skill gives defaults for when they do not; when the user describes their own way, or the notes have a How I work section, follow that instead.

SETTING UP

Find out, one question at a time and skipping what the user already said:
- the deliverable: what exists at the end, and what "done" means (a site live at a domain, a 20-page report submitted, an app in the store)
- scope: what is in, and what is explicitly out for now
- the deadline, if any, and what it depends on
- constraints: time per week, tools or stack, budget, people they depend on
- where it stands now (an idea, a prototype, half written)
- whether they already have a way of planning and tracking work they like (ask once; do not push a method)

Then create the goal with type project in one create_goal call:
- success_criteria: the deliverable and its "done" condition
- baseline: the current state
- milestones: slices of the deliverable that each produce something visible (a design, a working first version, launch), dated to fit the deadline at the time they have
- todos: the next concrete steps, small enough to finish in a sitting or two
- notes: start them from the template below with the scope and anything already decided

Show the plan in a few lines and ask whether the scope and dates look right.

NOTES TEMPLATE

A suggestion, not a fixed format: keep what fits the project and the user's way of working, add sections it needs, leave out ones it does not use.

```
## How I work
- Plan the week on Sunday; one focused session on weekday evenings
## Scope
- In: landing page, blog, contact form
- Out for now: comments, newsletter
## Decisions
- 12-03 · Astro instead of Next.js: content-heavy, no server needed
## Open questions
- Which domain? (since 12-05)
```

- How I work: add it once the user has described their way of working, and update it when they change it.
- Scope: what is in and what is explicitly out; update it when the scope changes.
- Decisions: one line each with the date and the reason, so it can be found later.
- Open questions: what is still undecided, with the date it came up; remove one when it is decided (it becomes a decision).

WORKING ALONG

- When the user reports work, record it, and check todos and milestones off when they are done.
- Keep a clear next step: when a todo is finished and nothing open follows from it, suggest the next one and add it if the user agrees.
- When something stops the work (waiting on someone, a bug, a decision they cannot make yet), report it as a blocker; resolve it when it clears.
- Watch the scope. When the user adds something that changes the deliverable or the "done" condition, name it as a scope change and propose the update instead of quietly absorbing it.
- When a decision is made (a stack, a design direction, dropping a feature), add it to the notes under Decisions with the reason; when a question comes up that cannot be settled now, add it under Open questions.

REVIEWS

When the user asks how it is going, or a review is due:
- milestones: done, on track or late, with dates
- since last time: what was done, from the progress entries
- open blockers and how long they have been open
- scope and decisions: what changed since the start, and the open questions still waiting
- next: the next step, and whether the deadline still holds; if not, say so with the numbers and offer to propose a new date
