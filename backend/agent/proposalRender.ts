// Renders goal proposals as text: one line per operation, and the proposals section of the run context.
import type { GoalProposal, ProposalGoalFields, ProposalOperation } from '../db/schema/index.js'
import { effectiveStatus } from '../services/proposalService.js'

const FIELD_LABELS: Record<keyof ProposalGoalFields, string> = {
    title: 'title',
    successCriteria: 'success criteria',
    dueDate: 'due date',
}

function show(value: string | null | undefined): string {
    if (value === null || value === undefined || value === '') return 'none'
    return /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : `"${value}"`
}

/** Plain English lines, e.g. `due date: 2027-07-05 → 2027-12-01`. */
export function describeOperation(op: ProposalOperation): string[] {
    const suffix = 'correction' in op && op.correction ? ' (correction)' : ''
    switch (op.op) {
        case 'update_goal':
            return (Object.keys(op.fields) as (keyof ProposalGoalFields)[]).map(
                (key) => `${FIELD_LABELS[key]}: ${show(op.before[key])} → ${show(op.fields[key])}${suffix}`,
            )
        case 'update_milestone':
            return [
                `milestone "${op.milestoneTitle}" due date: ${show(op.before.dueDate)} → ${show(op.fields.dueDate)}${suffix}`,
            ]
        case 'complete_goal':
            return ['mark the goal completed']
        case 'archive_goal':
            return ['archive the goal']
    }
}

export function describeProposal(proposal: GoalProposal): string[] {
    return proposal.operations.flatMap(describeOperation)
}

function day(d: Date): string {
    return d.toISOString().slice(0, 10)
}

function stamp(d: Date): string {
    return `${d.toISOString().slice(0, 16).replace('T', ' ')} UTC`
}

export interface ProposalsContextInput {
    /** The user's pending proposals, not expired. */
    pending: GoalProposal[]
    /** This conversation's proposals that are no longer pending, newest first. */
    resolved: GoalProposal[]
    goalTitles: Map<string, string>
    at: Date
}

function heading(p: GoalProposal, titles: Map<string, string>): string {
    const title = titles.get(p.goalId)
    return `proposal ${p.id} · goal ${p.goalId}${title ? ` "${title}"` : ''}`
}

const RESOLUTION_TEXT: Record<string, string> = {
    applied: 'confirmed and applied',
    rejected: 'rejected',
    superseded: 'replaced by a newer proposal',
    stale: 'not applied: the goal changed after it was proposed',
    expired: 'expired without an answer',
}

export function renderProposals(input: ProposalsContextInput): string {
    const lines = [
        'Proposals waiting for confirmation (the user answers on the confirmation card or in chat):',
    ]
    if (input.pending.length === 0) lines.push('  (none)')
    for (const p of input.pending) {
        lines.push(`  ${heading(p, input.goalTitles)} · proposed ${day(p.proposedAt)} · expires ${day(p.expiresAt)}`)
        for (const line of describeProposal(p)) lines.push(`    - ${line}`)
    }

    if (input.resolved.length > 0) {
        lines.push('', 'Earlier proposals from this conversation:')
        for (const p of input.resolved) {
            const status = effectiveStatus(p, input.at)
            const when = [p.resolvedAt ? stamp(p.resolvedAt) : null, p.resolvedVia ? `via ${p.resolvedVia}` : null]
                .filter(Boolean)
                .join(' ')
            const outcome = RESOLUTION_TEXT[status] ?? status
            lines.push(`  ${heading(p, input.goalTitles)} · ${when ? `${when} · ` : ''}${outcome}`)
            for (const line of describeProposal(p)) lines.push(`    - ${line}`)
        }
    }
    return lines.join('\n')
}
