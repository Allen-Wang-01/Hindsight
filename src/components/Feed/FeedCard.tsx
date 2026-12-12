import { useCallback, useState } from 'react'
import { Link } from 'react-router-dom'
import type { DismissReason, FeedCard as FeedCardData } from '../../types/api'
import DismissMenu from './DismissMenu'
import styles from './Feed.module.scss'

interface FeedCardProps {
    card: FeedCardData
    onDismiss: (cardId: string, reason: DismissReason, note: string) => void
}

/** One feed card: what the agent can do, why now, and its actions. */
const FeedCard = ({ card, onDismiss }: FeedCardProps) => {
    const [menuOpen, setMenuOpen] = useState(false)
    const closeMenu = useCallback(() => setMenuOpen(false), [])

    return (
        <article className={styles.card}>
            {card.goal && (
                <Link to={`/goals/${card.goal.id}`} className={styles.goal}>
                    {card.goal.title}
                </Link>
            )}
            <h3 className={styles.title}>{card.title}</h3>
            <p className={styles.body}>{card.body}</p>
            <div className={styles.actions}>
                <div className={styles.dismissWrap}>
                    <button
                        type="button"
                        className={styles.secondaryButton}
                        aria-haspopup="menu"
                        aria-expanded={menuOpen}
                        onClick={() => setMenuOpen((open) => !open)}
                    >
                        Dismiss
                    </button>
                    {menuOpen && (
                        <DismissMenu
                            onClose={closeMenu}
                            onDismiss={(reason, note) => {
                                setMenuOpen(false)
                                onDismiss(card.id, reason, note)
                            }}
                        />
                    )}
                </div>
            </div>
        </article>
    )
}

export default FeedCard
