import type { Milestone } from '../../types/api'
import { daysAgo, formatDate } from '../../utils/dates'
import styles from './Goals.module.scss'

/** Today in UTC, matching how the server judges due dates. */
function todayUtc(): string {
    return new Date().toISOString().slice(0, 10)
}

const MilestoneTimeline = ({ milestones }: { milestones: Milestone[] }) => {
    if (milestones.length === 0) return <p className={styles.emptyNote}>No milestones yet. Plan some in chat.</p>
    const today = todayUtc()

    return (
        <ol className={styles.timeline}>
            {milestones.map((m) => {
                const done = m.status === 'done'
                const overdue = !done && m.dueDate !== null && m.dueDate < today
                return (
                    <li key={m.id} className={`${styles.milestone} ${done ? styles.milestoneDone : ''}`}>
                        <span className={styles.milestoneDot} aria-hidden="true" />
                        <div className={styles.milestoneBody}>
                            <span className={styles.milestoneTitle}>{m.title}</span>
                            <span className={styles.milestoneMeta}>
                                {done && m.completedAt && `Done ${daysAgo(m.completedAt)}`}
                                {!done && m.dueDate && `Due ${formatDate(m.dueDate)}`}
                                {overdue && <span className={styles.overdue}> · overdue</span>}
                            </span>
                        </div>
                    </li>
                )
            })}
        </ol>
    )
}

export default MilestoneTimeline
