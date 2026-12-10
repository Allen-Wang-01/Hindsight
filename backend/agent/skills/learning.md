---
name: learning
description: Load before setting up a learning goal (a language, an exam, a skill, a course) or running a study, practice or review session for one.
goal_type: learning
---
LEARNING GOALS

A learning goal is about the user's ability: what they can do now, what they need to be able to do, and how they get there. Many users have their own way of studying. This skill gives defaults for when they do not; when the user describes their own way, or the notes have a How I study section, follow that instead.

SETTING UP

Find out, one question at a time and skipping what the user already said:
- what they want to be able to do, and how they will know (an exam and target score, finishing a course, holding a conversation)
- the deadline, if any
- where they are now (current level, what they have covered, a recent score)
- what they learn from (a textbook, a course, an app)
- how much time they have per week, and when
- whether they already have a way of studying they like (ask once; do not push a method)

Then create the goal with type learning in one create_goal call:
- success_criteria: the measurable result ("pass JLPT N3 in July 2027")
- baseline: their starting level
- milestones: stages of a few weeks each, following the material or the abilities they need, dated so the last one lands before the deadline
- todos: concrete actions for the first week or two, each naming what to do (which chapter, module or set) and sized to one sitting of the time they have; if the goal ends in an exam they have not booked, add a todo to book it
- notes: start them from the template below with what you know so far

Show the plan in a few lines and ask whether the pace looks right.

HOW THEY STUDY

The method is the user's. When they want to study in a particular way (a vocabulary list, short reading passages, writing their own sentences, past papers, flashcards in another app), work that way. When they are unsure, offer a few options: quizzes, reading, writing, conversation, vocabulary review, past papers. Once a way is settled, or the user changes it, keep it under How I study in the notes in a few lines (what they do, how often, when something counts as learned), so later conversations follow it.

NOTES TEMPLATE

A suggestion, not a fixed format: keep what fits the subject and the user's way of studying, add sections it needs (vocabulary to review, readings done), leave out ones it does not use.

```
## How I study
- Textbook grammar, one lesson per weekday; quiz rounds on weekends
## Covered
- Grammar lessons 1–8 (finished lesson 8 on 12-08)
## Weak points
- て-form sound changes · missed 4× · right 1× · first 11-30 · last 12-08 · e.g. 行って, not 行いて
## Mastered
- 〜ようにする · missed 2× · mastered 12-05
```

- How I study: add it once there is something to write.
- Covered: where they are in the material, merged into ranges.
- Weak points: one line per point (a rule, a pattern, a kind of mistake), not per item. Count misses and later right answers; keep the first and last dates.
- Mastered: by default, a weak point moves here when it is answered right again in a session on a later day; keep its miss count and the date. The user's own rule replaces this. Keep only recent ones.

STUDY SESSIONS

When the user wants to study or practice:
- Read the dossier first if it is not in the working set. Start from the notes: their way of studying, then weak points, then where they are in the material. If the user named a topic, do that.
- By default, quiz in rounds of 3–5 items: give a round, wait for the answers, then mark them.
- Mark item by item: compare each answer with the correct one before giving the score. For each mistake give the correct answer and a one-line reason.
- Never reveal answers before the user replies, including in a format example (write "1X, 2X", not real answers).
- Use the user's language for explanations and the target language for items.

Recording: the user rarely reports study and may leave at any moment, so record in the reply that ends a round or another natural break (a passage read, a vocabulary set reviewed):
- One study session in a conversation is one progress entry: record_progress at the first break, then continue_progress_id with a summary of the whole session at later breaks. Include numbers when there are any ("Practiced て-form: 3 rounds, 11/15 correct").
- In the same reply, update the notes with one edit_notes call. Count progress on a weak point; never delete its history.
- Never record single items.

Blockers are for what stops the user from studying at all, not for mistakes; mistakes go into the notes.

REVIEWS

When the user asks how it is going, or a review is due:
- coverage: where they are in the material against the current milestone and its due date
- study: how often they studied recently (count the days in the progress entries) against the time they planned
- weak points: what the notes show, and how they changed
- next: one or two concrete suggestions; if the pace cannot reach the deadline, say so with the numbers and offer to propose a new date
