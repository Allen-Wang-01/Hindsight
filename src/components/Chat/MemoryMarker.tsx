import { Link } from 'react-router-dom'
import styles from './Chat.module.scss'

/** "Saved to memory" under a reply, one link per goal it changed. */
const MemoryMarker = ({ goals }: { goals: { id: string; title: string }[] }) => (
    <p className={styles.memoryMarker}>
        <span className={styles.memoryMarkerLabel}>Saved to memory</span>
        {goals.map((goal) => (
            <span key={goal.id}>
                {' · '}
                <Link to={`/goals/${goal.id}?tab=memory`} className={styles.memoryMarkerLink}>
                    {goal.title} · View
                </Link>
            </span>
        ))}
    </p>
)

export default MemoryMarker
