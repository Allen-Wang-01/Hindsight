// Tool definitions for the goal chat agent (goal tools, then notes, user memory and skill tools). strict is false: handlers validate arguments themselves.
import type OpenAI from 'openai'
import { hashInput } from '../../lib/hash.js'
import { GOAL_CONVERSATION_TOOLS } from './goalConversations.js'
import { NOTES_TOOLS } from './notesTools.js'
import { SKILL_TOOLS } from './skillTools.js'
import { USER_MEMORY_TOOLS } from './userMemoryTools.js'

type JsonSchema = Record<string, unknown>

const DATE = 'Calendar date as YYYY-MM-DD.'
const VERBATIM = "Keep the user's own wording and language."

const goalId: JsonSchema = {
    type: 'string',
    description: 'Goal id from the active goal list or a dossier. Never invent one.',
}
const milestoneId: JsonSchema = { type: 'string', description: 'Milestone id from the goal dossier.' }
const todoId: JsonSchema = { type: 'string', description: 'Todo id from the goal dossier.' }
const blockerId: JsonSchema = { type: 'string', description: 'Blocker id from the goal dossier.' }
const correction: JsonSchema = {
    type: 'boolean',
    description: 'true when this fixes a value that was recorded wrong, rather than a change of plan.',
}
const CONFIRMATION =
    'These changes are not applied by this call: they become a proposal the user confirms on a card. '
const title = (what: string): JsonSchema => ({ type: 'string', description: `${what} ${VERBATIM}` })
const nullableDate = (what: string): JsonSchema => ({
    type: ['string', 'null'],
    description: `${what} ${DATE} Pass null to clear it.`,
})
const nullableText = (what: string): JsonSchema => ({
    type: ['string', 'null'],
    description: `${what} ${VERBATIM} Pass null to clear it.`,
})

function tool(name: string, description: string, properties: JsonSchema, required: string[]): OpenAI.Responses.Tool {
    return {
        type: 'function',
        name,
        strict: false,
        description,
        parameters: { type: 'object', properties, required },
    }
}

export const GOAL_TOOLS: OpenAI.Responses.Tool[] = [
    tool(
        'get_goal_dossier',
        'Read the full current state of one goal: status with reasons, milestones, open todos, open blockers, ' +
            'recent progress and the next step, with every id you need for other tools. ' +
            'Read it before changing a goal you have not looked at in this conversation, ' +
            'or when the working set shows it is not loaded.',
        { goal_id: goalId },
        ['goal_id'],
    ),
    tool(
        'create_goal',
        'Create a new goal, optionally with its initial milestones and todos in the same call. ' +
            'Use it once the user has said what they want to achieve; do not create goals they did not ask for.',
        {
            type: {
                type: 'string',
                enum: ['learning', 'project'],
                description: 'learning: building a skill or passing an exam. project: shipping or finishing something.',
            },
            title: title('Short name of the goal.'),
            description: nullableText('What the goal is about.'),
            motivation: nullableText('Why the user wants it.'),
            success_criteria: nullableText('How the user will know it is achieved.'),
            baseline: nullableText('Where the user is starting from.'),
            due_date: nullableDate('Target date for the whole goal.'),
            milestones: {
                type: 'array',
                description: 'Initial milestones, in order.',
                items: {
                    type: 'object',
                    properties: { title: title('Milestone name.'), due_date: nullableDate('Milestone due date.') },
                    required: ['title'],
                },
            },
            todos: {
                type: 'array',
                description: 'Initial todos, in order.',
                items: {
                    type: 'object',
                    properties: {
                        title: title('Todo text.'),
                        due_date: nullableDate('Todo due date.'),
                        milestone_index: {
                            type: 'integer',
                            description: '0-based index into the milestones array of this call, to attach the todo to it.',
                        },
                    },
                    required: ['title'],
                },
            },
            notes: {
                type: 'string',
                description: "Initial goal notes in Markdown, following the template in the goal type's skill.",
            },
        },
        ['type', 'title'],
    ),
    tool(
        'update_goal',
        "Change a goal's title, description, motivation, success criteria, baseline or due date. " +
            'Pass only the fields that change. Description, motivation and baseline are applied at once. ' +
            `Title, success criteria and due date change the commitment. ${CONFIRMATION}`,
        {
            goal_id: goalId,
            title: title('New goal name.'),
            description: nullableText('What the goal is about.'),
            motivation: nullableText('Why the user wants it.'),
            success_criteria: nullableText('How the user will know it is achieved.'),
            baseline: nullableText('Where the user is starting from.'),
            due_date: nullableDate('Target date for the whole goal.'),
            correction,
        },
        ['goal_id'],
    ),
    tool(
        'set_goal_lifecycle',
        'Complete, archive or reopen a goal. Reopening is applied at once. Completing or archiving ends the goal: ' +
            CONFIRMATION,
        {
            goal_id: goalId,
            action: {
                type: 'string',
                enum: ['complete', 'archive', 'reopen'],
                description: 'complete: achieved. archive: set aside without achieving. reopen: make active again.',
            },
        },
        ['goal_id', 'action'],
    ),
    tool(
        'add_milestone',
        'Add a milestone at the end of a goal\'s milestone list.',
        { goal_id: goalId, title: title('Milestone name.'), due_date: nullableDate('Milestone due date.') },
        ['goal_id', 'title'],
    ),
    tool(
        'update_milestone',
        'Rename a milestone or change its due date. Pass only the fields that change. A new name is applied ' +
            `at once. A new due date: ${CONFIRMATION}`,
        {
            goal_id: goalId,
            milestone_id: milestoneId,
            title: title('New milestone name.'),
            due_date: nullableDate('Milestone due date.'),
            correction,
        },
        ['goal_id', 'milestone_id'],
    ),
    tool(
        'complete_milestone',
        'Mark a milestone as done when the user says they reached it. Calling it on a done milestone changes nothing.',
        { goal_id: goalId, milestone_id: milestoneId },
        ['goal_id', 'milestone_id'],
    ),
    tool(
        'add_todo',
        'Add a todo at the end of a goal\'s todo list, optionally attached to a milestone.',
        {
            goal_id: goalId,
            title: title('Todo text.'),
            due_date: nullableDate('Todo due date.'),
            milestone_id: { type: ['string', 'null'], description: 'Milestone id to attach the todo to.' },
        },
        ['goal_id', 'title'],
    ),
    tool(
        'update_todo',
        'Change a todo\'s text, due date or milestone. Pass only the fields that change.',
        {
            goal_id: goalId,
            todo_id: todoId,
            title: title('New todo text.'),
            due_date: nullableDate('Todo due date.'),
            milestone_id: { type: ['string', 'null'], description: 'Milestone id to attach to; null to detach.' },
            correction,
        },
        ['goal_id', 'todo_id'],
    ),
    tool(
        'set_todo_status',
        'Check off, reopen or drop a todo. done when the user did it, dropped when they decided not to, ' +
            'open to undo either. Setting the status it already has changes nothing.',
        {
            goal_id: goalId,
            todo_id: todoId,
            status: { type: 'string', enum: ['done', 'open', 'dropped'] },
        },
        ['goal_id', 'todo_id', 'status'],
    ),
    tool(
        'record_progress',
        'Record something the user did toward a goal. Call it whenever the user reports progress, then tell ' +
            'them it was recorded. For a finished todo or milestone use set_todo_status or complete_milestone instead. ' +
            'To extend an entry recorded earlier in this conversation for the same ongoing activity (a practice ' +
            'session that goes on), pass continue_progress_id instead of recording a new entry.',
        {
            goal_id: goalId,
            summary: title(
                'One sentence on what the user did, with any numbers they gave. When continuing, the whole updated ' +
                    'sentence, covering everything so far.',
            ),
            occurred_at: {
                type: 'string',
                description: `When it happened, if not today: ${DATE} or an ISO 8601 timestamp. Never in the future. Not with continue_progress_id.`,
            },
            continue_progress_id: {
                type: 'string',
                description:
                    'Event id of a progress entry recorded earlier in this conversation, to replace its summary ' +
                    'instead of adding an entry. The entry keeps its time.',
            },
        },
        ['goal_id', 'summary'],
    ),
    tool(
        'correct_progress',
        'Fix a progress entry that was recorded wrong (wrong summary or wrong day). Use the event id from the ' +
            "dossier's recent progress. Only entries of kind progress can be corrected; for a todo or milestone " +
            'checked off by mistake, reopen the todo instead.',
        {
            goal_id: goalId,
            progress_event_id: { type: 'string', description: 'Progress event id from the goal dossier.' },
            summary: title('The corrected sentence.'),
            occurred_at: {
                type: 'string',
                description: `The corrected time: ${DATE} or an ISO 8601 timestamp. Never in the future.`,
            },
        },
        ['goal_id', 'progress_event_id'],
    ),
    tool(
        'resolve_proposal',
        "Confirm or reject a pending proposal when the user answers it in chat instead of on the card. Only call " +
            'it after the user has clearly said yes or no to that proposal in a message after it was made.',
        {
            proposal_id: { type: 'string', description: 'Proposal id from the pending proposals list.' },
            decision: { type: 'string', enum: ['confirm', 'reject'] },
        },
        ['proposal_id', 'decision'],
    ),
    tool(
        'report_blocker',
        'Record something that is stopping the user. If the dossier already lists the same blocker, pass its ' +
            'blocker_id to count another occurrence instead of creating a duplicate; otherwise pass a title.',
        {
            goal_id: goalId,
            blocker_id: { type: 'string', description: 'Existing blocker id, to count it again.' },
            title: title('Short name of a new blocker.'),
            description: { type: 'string', description: `Details of a new blocker. ${VERBATIM}` },
        },
        ['goal_id'],
    ),
    tool(
        'search_history',
        "Search the user's past progress entries and summaries of earlier conversations by meaning. Use it when " +
            'the user asks about the past (what happened, when, why something was decided) or refers to something ' +
            'discussed before that is not in the dossiers or this conversation. Returns up to 8 results, best first, ' +
            'each with a date, a summary and a relatedness of "strong" or "weak". Treat weak results as leads, not ' +
            'facts, and never report relatedness as a score. count 0 means nothing was found, which is an answer.',
        {
            query: { type: 'string', description: 'What to look for, in natural language. Any language works.' },
            goal_id: { ...goalId, description: 'Limit the search to one goal. Leave it out when unsure.' },
        },
        ['query'],
    ),
    tool(
        'resolve_blocker',
        'Mark a blocker resolved when the user says it no longer stops them.',
        { goal_id: goalId, blocker_id: blockerId },
        ['goal_id', 'blocker_id'],
    ),
    ...GOAL_CONVERSATION_TOOLS,
    ...NOTES_TOOLS,
    ...USER_MEMORY_TOOLS,
    ...SKILL_TOOLS,
]

/** Fingerprint of the definitions above, recorded on every goal chat trace row. */
export const GOAL_TOOLS_HASH = hashInput(JSON.stringify(GOAL_TOOLS))
