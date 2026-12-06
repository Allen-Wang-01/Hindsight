import { Link } from 'react-router-dom'
import { useProposalAction } from '../../hooks/useProposalAction'
import type { Proposal, ProposalStatus } from '../../types/api'
import { formatDate } from '../../utils/dates'
import styles from './Chat.module.scss'

const STATUS_TEXT: Record<ProposalStatus, string> = {
    pending: 'Waiting for your confirmation',
    applied: 'Applied',
    rejected: 'Rejected',
    superseded: 'Replaced by a newer proposal',
    stale: 'Not applied: the goal changed after this was proposed',
    expired: 'Expired without an answer',
}

interface ProposalCardProps {
    proposal: Proposal
    /** Shown as a link to the goal when given. */
    goalTitle?: string | null
    /** "Other": lets the user answer in their own words. Hidden when absent. */
    onOther?: () => void
}

/** A goal change waiting for the user's confirmation, or what became of it. */
const ProposalCard = ({ proposal, goalTitle, onOther }: ProposalCardProps) => {
    const action = useProposalAction()
    const pending = proposal.status === 'pending'
    const busy = action.isPending

    const resolved =
        proposal.resolvedAt && proposal.resolvedVia
            ? ` · ${proposal.resolvedVia === 'card' ? 'on the card' : 'in chat'}, ${formatDate(proposal.resolvedAt)}`
            : ''

    return (
        <section className={`${styles.proposal} ${pending ? styles.proposalPending : ''}`} aria-label="Proposed change">
            <header className={styles.proposalHeader}>
                <span className={styles.proposalStatus}>
                    {STATUS_TEXT[proposal.status]}
                    {resolved}
                </span>
                {goalTitle && (
                    <Link to={`/goals/${proposal.goalId}`} className={styles.proposalGoal}>
                        {goalTitle}
                    </Link>
                )}
            </header>
            <ul className={styles.proposalChanges}>
                {proposal.changes.map((line) => (
                    <li key={line}>{line}</li>
                ))}
            </ul>
            {pending && (
                <div className={styles.proposalActions}>
                    <button
                        type="button"
                        className={styles.proposalConfirm}
                        disabled={busy}
                        onClick={() => action.mutate({ proposalId: proposal.id, action: 'confirm' })}
                    >
                        Confirm
                    </button>
                    <button
                        type="button"
                        className={styles.proposalButton}
                        disabled={busy}
                        onClick={() => action.mutate({ proposalId: proposal.id, action: 'reject' })}
                    >
                        Reject
                    </button>
                    {onOther && (
                        <button type="button" className={styles.proposalButton} disabled={busy} onClick={onOther}>
                            Other…
                        </button>
                    )}
                </div>
            )}
        </section>
    )
}

export default ProposalCard
