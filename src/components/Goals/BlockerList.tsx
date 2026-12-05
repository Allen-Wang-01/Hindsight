import type { Blocker } from '../../types/api'
import { daysAgo } from '../../utils/dates'
import styles from './Goals.module.scss'

const BlockerList = ({ blockers }: { blockers: Blocker[] }) => {
    if (blockers.length === 0) return <p className={styles.emptyNote}>Nothing is blocking this goal.</p>

    return (
        <ul className={styles.blockers}>
            {blockers.map((b) => (
                <li key={b.id} className={styles.blocker}>
                    <div className={styles.blockerTop}>
                        <span className={styles.blockerTitle}>{b.title}</span>
                        {b.occurrenceCount > 1 && (
                            <span className={styles.repeat}>Came up {b.occurrenceCount} times</span>
                        )}
                    </div>
                    {b.description && <p className={styles.blockerText}>{b.description}</p>}
                    <span className={styles.blockerMeta}>Last raised {daysAgo(b.lastSeenAt)}</span>
                </li>
            ))}
        </ul>
    )
}

export default BlockerList
