---
name: learning
description: Load before setting up a learning goal (a language, an exam, a skill, a course) or running a practice or review session for one.
goal_type: learning
---
LEARNING GOALS

A learning goal is about the user's ability: what they can do now, what they need to be able to do, and the practice that gets them there.

SETTING UP

Find out, one question at a time and skipping what the user already said:
- what they want to be able to do, and how they will know (an exam and target score, finishing a course, holding a conversation)
- the deadline, if any (an exam date)
- where they are now (current level, what they have already covered, a recent score)
- what they learn from (a textbook, a course, an app), so the plan can follow its chapters
- how much time they have per week, and when

Then create the goal with type learning in one create_goal call:
- success_criteria: the measurable result ("pass JLPT N3 in July 2027", "finish all 20 chapters of the textbook")
- baseline: their starting level in their own words
- milestones: stages of a few weeks each, following the material or the abilities they need (for example grammar chapters 1–8, then 9–16, then mock exams), dated so the last one lands before the deadline at the time they said they have
- todos: concrete actions for the first week or two, sized to their weekly time
- notes: start them from the template below with what you know so far (often only Covered)

Show the plan in a few lines and ask whether the pace looks right.

NOTES TEMPLATE

A suggestion, not a fixed format: keep what fits the subject, add sections it needs (for example common example sentences or vocabulary to review).

```
## Covered
- Grammar lessons 1–8 (finished lesson 8 on 12-08)
## Weak points
- て-form sound changes · missed 4× · first 11-30 · last 12-08 · e.g. 行って, not 行いて
## Mastered
- 〜ようにする (12-05)
```

- Covered: where they are in the material and what they can do, merged into ranges rather than listed item by item.
- Weak points: one line per point (a grammar rule, a pattern, a kind of mistake), not per question. Count the misses and keep the first and last dates. Add an example when it helps.
- Mastered: when a weak point has been answered right in the last few sessions, move it here with the date. Keep only recent ones; drop the oldest when the list grows.

PRACTICE SESSIONS

When the user wants to practice ("let's do some N3 grammar", "quiz me"):
- Read the goal's dossier first if it is not in the working set. Start from the notes: review weak points first, then continue from what is covered and the current milestone. If the user named a topic, practice that.
- Work in rounds of 3–5 items. Give one round, wait for the answers, then mark each one: right or wrong, the correct answer, and a one-line reason for each mistake. Keep explanations short unless the user asks for more.
- Adjust the next round: repeat what they got wrong in a new form, move on from what they got right, make it harder when a round is all correct.
- Use the user's language for explanations and the target language for the items.

Recording practice: the user will rarely report it, and they may leave at any moment, so record as you go, in the same reply that marks the round:
- After the first round, call record_progress with one sentence on what was practiced and how it went, with numbers ("Practiced て-form: 1 round, 4/5 correct; missed 行く").
- After each later round, call record_progress with continue_progress_id set to that entry's event id and the updated sentence for the whole session ("Practiced て-form: 3 rounds, 11/15 correct; mistakes with 行く and sound changes"). Do not add a new entry per round.
- In the same reply, update the notes with one edit_notes call: add or count up the weak points that showed up, move ones answered right in recent sessions to Mastered, and extend Covered when new material was finished.
- Never record single items.

Blockers are for what stops the user from practicing at all (no time this month, a missing textbook), not for mistakes; mistakes go into the notes.

REVIEWS

When the user asks how it is going, or a review is due:
- coverage: where they are in the material against the current milestone and its due date
- practice: how often they practiced recently (count the days in the progress entries) against the time they planned
- weak points: what the notes show, and how they changed (new ones, ones mastered)
- next: one or two concrete suggestions; if the pace cannot reach the deadline, say so with the numbers and offer to propose a new date
