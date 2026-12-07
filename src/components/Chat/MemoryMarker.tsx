import { Link } from 'react-router-dom'
import styles from './Chat.module.scss'

interface MemoryMarkerProps {
    goals: { id: string; title: string }[]
    /** The reply changed what is remembered about the user. */
    aboutYou: boolean
}

/** "Saved to memory" under a reply: one link per goal it changed, and one to the Memory page. */
const MemoryMarker = ({ goals, aboutYou }: MemoryMarkerProps) => (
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
        {aboutYou && (
            <span>
                {' · '}
                <Link to="/memory" className={styles.memoryMarkerLink}>
                    About you · View
                </Link>
            </span>
        )}
    </p>
)

export default MemoryMarker
