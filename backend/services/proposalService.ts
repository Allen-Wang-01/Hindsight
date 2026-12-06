// Goal changes that wait for the user's confirmation: propose, then apply or reject.
import { pg } from '../db/client.js'
import type {
    Goal,
    GoalProposal,
    ProposalGoalFields,
    ProposalOperation,
    ProposalResolution,
    ProposalStatus,
} from '../db/schema/index.js'
import type { Db } from '../db/types.js'
import { now } from '../lib/clock.js'
import * as goalRepo from '../repositories/goalRepository.js'
import * as milestoneRepo from '../repositories/milestoneRepository.js'
import * as proposalRepo from '../repositories/proposalRepository.js'
import { DomainValidationError, NotFoundError } from './errors.js'
import {
    applyArchiveGoal,
    applyCompleteGoal,
    applyGoalPatch,
    applyMilestonePatch,
    normalizeGoalFields,
    normalizeMilestoneFields,
} from './goalService.js'
import { mutateGoal, type ChangeDraft, type Source } from './goalMutation.js'

export const PROPOSAL_TTL_DAYS = 7

const GOAL_FIELDS = ['title', 'successCriteria', 'dueDate'] as const

export type ProposalInput =
    | { op: 'update_goal'; fields: ProposalGoalFields; correction?: boolean }
    | { op: 'complete_goal' }
    | { op: 'archive_goal' }
    | { op: 'update_milestone'; milestoneId: string; dueDate: string | null; correction?: boolean }

function correctionFlag(value: boolean | undefined): { correction?: true } {
    return value ? { correction: true } : {}
}

export type EffectiveProposalStatus = ProposalStatus | 'expired'

export function effectiveStatus(proposal: GoalProposal, at: Date = now()): EffectiveProposalStatus {
    if (proposal.status === 'pending' && proposal.expiresAt.getTime() <= at.getTime()) return 'expired'
    return proposal.status
}

function same(a: unknown, b: unknown): boolean {
    return JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
}

function isLifecycleOp(op: ProposalOperation): boolean {
    return op.op === 'complete_goal' || op.op === 'archive_goal'
}

/** Field changes first, lifecycle last. */
function ordered(ops: ProposalOperation[]): ProposalOperation[] {
    return [...ops.filter((o) => !isLifecycleOp(o)), ...ops.filter(isLifecycleOp)]
}

function pickGoalFields(fields: ProposalGoalFields): ProposalGoalFields {
    const normalized = normalizeGoalFields(fields)
    const out: ProposalGoalFields = {}
    for (const key of GOAL_FIELDS) {
        if (normalized[key] !== undefined) (out as Record<string, unknown>)[key] = normalized[key]
    }
    return out
}

async function mergeInput(
    ops: ProposalOperation[],
    input: ProposalInput,
    goal: Goal,
    tx: Db,
): Promise<ProposalOperation[]> {
    switch (input.op) {
        case 'update_goal': {
            const previous = ops.find((o) => o.op === 'update_goal')
            const merged = { ...(previous?.fields ?? {}), ...pickGoalFields(input.fields) }
            const fields: ProposalGoalFields = {}
            const before: ProposalGoalFields = {}
            for (const key of GOAL_FIELDS) {
                if (merged[key] === undefined || same(merged[key], goal[key])) continue
                ;(fields as Record<string, unknown>)[key] = merged[key]
                ;(before as Record<string, unknown>)[key] = goal[key]
            }
            const rest = ops.filter((o) => o.op !== 'update_goal')
            if (Object.keys(fields).length === 0) return rest
            return [...rest, { op: 'update_goal', fields, before, ...correctionFlag(input.correction) }]
        }
        case 'complete_goal':
        case 'archive_goal':
            return [...ops.filter((o) => !isLifecycleOp(o)), { op: input.op }]
        case 'update_milestone': {
            const milestone = await milestoneRepo.findById(goal.id, input.milestoneId, tx)
            if (!milestone) throw new NotFoundError('milestone', input.milestoneId)
            const { dueDate } = normalizeMilestoneFields({ dueDate: input.dueDate })
            const rest = ops.filter((o) => !(o.op === 'update_milestone' && o.milestoneId === milestone.id))
            if (same(dueDate, milestone.dueDate)) return rest
            return [
                ...rest,
                {
                    op: 'update_milestone',
                    milestoneId: milestone.id,
                    milestoneTitle: milestone.title,
                    fields: { dueDate: dueDate ?? null },
                    before: { dueDate: milestone.dueDate },
                    ...correctionFlag(input.correction),
                },
            ]
        }
    }
}

/**
 * Records changes for confirmation without touching the goal. Within one run, proposals for the
 * same goal merge into one; a new proposal supersedes the goal's other pending ones.
 * Returns null when nothing would change.
 */
export async function propose(
    userId: string,
    goalId: string,
    inputs: ProposalInput[],
    opts: { source?: Source; db?: Db } = {},
): Promise<GoalProposal | null> {
    const db = opts.db ?? pg
    const runId = opts.source?.runId
    return db.transaction(async (tx) => {
        const goal = await goalRepo.findByIdForUpdate(userId, goalId, tx)
        if (!goal) throw new NotFoundError('goal', goalId)
        if (goal.lifecycle !== 'active') {
            throw new DomainValidationError('goal_not_active', `Goal is ${goal.lifecycle}`)
        }

        const existing = runId ? await proposalRepo.findPendingForRun(goal.id, runId, tx) : undefined
        let ops = existing?.operations ?? []
        for (const input of inputs) ops = await mergeInput(ops, input, goal, tx)
        ops = ordered(ops)

        const at = now()
        if (existing) {
            if (ops.length === 0) {
                await proposalRepo.update(existing.id, { status: 'superseded', resolvedAt: at }, tx)
                return null
            }
            return (await proposalRepo.update(existing.id, { operations: ops }, tx))!
        }
        if (ops.length === 0) return null

        const proposal = await proposalRepo.insert(
            {
                userId,
                goalId: goal.id,
                sessionId: opts.source?.sessionId ?? null,
                runId: runId ?? null,
                operations: ops,
                proposedAt: at,
                expiresAt: new Date(at.getTime() + PROPOSAL_TTL_DAYS * 24 * 60 * 60 * 1000),
            },
            tx,
        )
        await proposalRepo.supersedePending(goal.id, proposal.id, at, tx)
        return proposal
    })
}

export interface ResolveOptions {
    via: ProposalResolution
    /** The run resolving it, when it comes from chat. */
    runId?: string
    db?: Db
}

export interface ApplyResult {
    proposal: GoalProposal
    /** stale: the goal changed after the proposal was made, so nothing was applied. */
    outcome: 'applied' | 'stale'
    /** Goal version after applying. */
    version?: number
}

async function lockPending(userId: string, proposalId: string, tx: Db, at: Date): Promise<GoalProposal> {
    const proposal = await proposalRepo.findByIdForUpdate(userId, proposalId, tx)
    if (!proposal) throw new NotFoundError('proposal', proposalId)
    const status = effectiveStatus(proposal, at)
    if (status === 'expired') throw new DomainValidationError('proposal_expired', 'Proposal has expired')
    if (status !== 'pending') throw new DomainValidationError('proposal_not_pending', `Proposal is ${status}`)
    return proposal
}

async function isStale(proposal: GoalProposal, goal: Goal, tx: Db): Promise<boolean> {
    if (goal.lifecycle !== 'active') return true
    for (const op of proposal.operations) {
        if (op.op === 'update_goal') {
            for (const key of Object.keys(op.fields) as (keyof ProposalGoalFields)[]) {
                if (!same(goal[key], op.before[key])) return true
            }
        }
        if (op.op === 'update_milestone') {
            const milestone = await milestoneRepo.findById(goal.id, op.milestoneId, tx)
            if (!milestone || !same(milestone.dueDate, op.before.dueDate)) return true
        }
    }
    return false
}

/**
 * Applies every operation in one goal mutation, exactly as proposed. Changes carry the
 * proposal's source. If the goal changed since, marks the proposal stale and applies nothing.
 */
export async function apply(userId: string, proposalId: string, opts: ResolveOptions): Promise<ApplyResult> {
    const db = opts.db ?? pg
    return db.transaction(async (tx) => {
        const at = now()
        const proposal = await lockPending(userId, proposalId, tx, at)
        if (opts.runId && proposal.runId === opts.runId) {
            throw new DomainValidationError('proposal_same_run', 'A proposal needs confirmation from a later message')
        }

        const goal = await goalRepo.findByIdForUpdate(userId, proposal.goalId, tx)
        if (!goal) throw new NotFoundError('goal', proposal.goalId)
        const resolved = { resolvedAt: at, resolvedVia: opts.via }

        if (await isStale(proposal, goal, tx)) {
            const updated = await proposalRepo.update(proposal.id, { status: 'stale', ...resolved }, tx)
            return { proposal: updated!, outcome: 'stale' }
        }

        const source = { sessionId: proposal.sessionId ?? undefined, runId: proposal.runId ?? undefined }
        const { version } = await mutateGoal(userId, goal.id, { source, db: tx }, async (ctx) => {
            const changes: ChangeDraft[] = []
            for (const op of proposal.operations) {
                const step =
                    op.op === 'update_goal'
                        ? await applyGoalPatch(ctx, op.fields)
                        : op.op === 'update_milestone'
                          ? await applyMilestonePatch(ctx, op.milestoneId, op.fields)
                          : op.op === 'complete_goal'
                            ? await applyCompleteGoal(ctx)
                            : await applyArchiveGoal(ctx)
                const correction = 'correction' in op && op.correction === true
                changes.push(
                    ...step.changes.map((c) =>
                        correction && c.kind === 'update' ? { ...c, kind: 'correction' as const } : c,
                    ),
                )
            }
            return { result: null, changes }
        })

        const updated = await proposalRepo.update(proposal.id, { status: 'applied', ...resolved }, tx)
        return { proposal: updated!, outcome: 'applied', version }
    })
}

export async function reject(userId: string, proposalId: string, opts: ResolveOptions): Promise<GoalProposal> {
    const db = opts.db ?? pg
    return db.transaction(async (tx) => {
        const at = now()
        const proposal = await lockPending(userId, proposalId, tx, at)
        const updated = await proposalRepo.update(
            proposal.id,
            { status: 'rejected', resolvedAt: at, resolvedVia: opts.via },
            tx,
        )
        return updated!
    })
}

export async function getProposal(userId: string, proposalId: string, db: Db = pg): Promise<GoalProposal> {
    const proposal = await proposalRepo.findById(userId, proposalId, db)
    if (!proposal) throw new NotFoundError('proposal', proposalId)
    return proposal
}

/** Pending and not expired, newest first. */
export async function listPending(userId: string, db: Db = pg): Promise<GoalProposal[]> {
    const at = now()
    const rows = await proposalRepo.listPendingByUser(userId, db)
    return rows.filter((p) => effectiveStatus(p, at) === 'pending')
}
