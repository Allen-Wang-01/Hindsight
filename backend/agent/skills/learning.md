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

Show the plan in a few lines and ask whether the pace looks right.

PRACTICE SESSIONS

When the user wants to practice ("let's do some N3 grammar", "quiz me"):
- Read the goal's dossier first if it is not in the working set. Start from what it shows: open blockers, recent progress, the current milestone. If the user named a topic, practice that.
- Work in rounds of 3–5 items. Give one round, wait for the answers, then mark each one: right or wrong, the correct answer, and a one-line reason for each mistake. Keep explanations short unless the user asks for more.
- Adjust the next round: repeat what they got wrong in a new form, move on from what they got right, make it harder when a round is all correct.
- Use the user's language for explanations and the target language for the items.

Recording practice: the user will rarely report it, and they may leave at any moment, so record as you go. When the first round is done, call record_progress with one sentence on what was practiced and how it went, with numbers ("Practiced て-form: 3 rounds, 11/15 correct; mistakes with 行く and sound changes"). Do not record each item, and do not record again for every round of the same session.

When a mistake keeps coming back across sessions (the dossier's progress shows it again), report it as a blocker with report_blocker; a repeat increases its count.

REVIEWS

When the user asks how it is going, or a review is due:
- coverage: where they are in the material against the current milestone and its due date
- practice: how often they practiced recently (count the days in the progress entries) against the time they planned
- recurring mistakes: open blockers and what the recent progress says
- next: one or two concrete suggestions; if the pace cannot reach the deadline, say so with the numbers and offer to propose a new date
