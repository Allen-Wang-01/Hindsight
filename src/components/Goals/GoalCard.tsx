import { Link } from 'react-router-dom'
import type { GoalCard as GoalCardData } from '../../types/api'
import { daysAgo, formatDate, plural } from '../../utils/dates'
import { mainReason, nextStepText, TYPE_LABELS } from '../../utils/goalStatusText'
import ProgressBar from './ProgressBar'
import StatusBadge from './StatusBadge'
import styles from './Goals.module.scss'

const GoalCard = ({ card }: { card: GoalCardData }) => {
    const { goal, status } = card
    const reason = mainReason(status)
    const next = nextStepText(card.nextStep)

    return (
        <Link to={`/goals/${goal.id}`} className={styles.card}>
            <div className={styles.cardTop}>
                <span className={styles.typeTag}>{TYPE_LABELS[goal.type]}</span>
                <StatusBadge status={status.status} />
            </div>
            <h2 className={styles.cardTitle}>{goal.title}</h2>
            {reason && <p className={styles.reason}>{reason}</p>}
            <ProgressBar progress={card.milestoneProgress} />
            {next && (
                <p className={styles.cardLine}>
                    <span className={styles.lineLabel}>Next</span> {next}
                </p>
            )}
            <div className={styles.cardMeta}>
                <span>{card.lastProgressAt ? `Progress ${daysAgo(card.lastProgressAt)}` : 'No progress yet'}</span>
                {goal.dueDate && <span>Due {formatDate(goal.dueDate)}</span>}
                {card.openBlockerCount > 0 && (
                    <span className={styles.blockerMeta}>{plural(card.openBlockerCount, 'blocker')}</span>
                )}
            </div>
        </Link>
    )
}

export default GoalCard
