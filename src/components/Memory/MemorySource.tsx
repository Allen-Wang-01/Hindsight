import { Link } from 'react-router-dom'
import styles from './Memory.module.scss'

interface MemorySourceProps {
    sessionId: string | null
    /** Titles of known conversations; a missing id means the conversation is gone. */
    titles: Record<string, string | null>
}

/** Where a memory or change came from: a conversation link, or the panel. */
const MemorySource = ({ sessionId, titles }: MemorySourceProps) => {
    if (!sessionId) return <span>from panel</span>
    if (!(sessionId in titles)) return <span>from a deleted conversation</span>
    return (
        <Link to={`/c/${sessionId}`} className={styles.link}>
            {titles[sessionId] ?? 'in conversation'}
        </Link>
    )
}

export default MemorySource
