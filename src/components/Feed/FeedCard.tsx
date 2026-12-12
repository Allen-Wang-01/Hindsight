import { useCallback, useState } from 'react'
import { Link } from 'react-router-dom'
import type { DismissReason, FeedCard as FeedCardData } from '../../types/api'
import DismissMenu from './DismissMenu'
import styles from './Feed.module.scss'

interface FeedCardProps {
    card: FeedCardData
    onChat: (cardId: string) => void
    onExecute: (cardId: string) => void
    onDismiss: (cardId: string, reason: DismissReason, note: string) => void
    /** "Do it" is running for this card. */
    executing?: boolean
}

/** One feed card: what the agent can do, why now, what "Do it" would change, and the actions. */
const FeedCard = ({ card, onChat, onExecute, onDismiss, executing = false }: FeedCardProps) => {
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
            {card.actions && (
                <ul className={styles.actionList} aria-label="What Do it will change">
                    {card.actions.map((line) => (
                        <li key={line}>{line}</li>
                    ))}
                </ul>
            )}
            <div className={styles.actions}>
                <div className={styles.dismissWrap}>
                    <button
                        type="button"
                        className={styles.secondaryButton}
                        aria-haspopup="menu"
                        aria-expanded={menuOpen}
                        disabled={executing}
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
                <button
                    type="button"
                    className={card.actions ? styles.secondaryButton : styles.primaryButton}
                    disabled={executing}
                    onClick={() => onChat(card.id)}
                >
                    Chat
                </button>
                {card.actions && (
                    <button
                        type="button"
                        className={styles.primaryButton}
                        disabled={executing}
                        onClick={() => onExecute(card.id)}
                    >
                        {executing ? 'Doing it…' : 'Do it'}
                    </button>
                )}
            </div>
        </article>
    )
}

export default FeedCard
