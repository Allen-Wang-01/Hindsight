import { useEffect, useRef, useState } from 'react'
import type { DismissReason } from '../../types/api'
import styles from './Feed.module.scss'

const NOTE_MAX_CHARS = 300

const REASONS: { reason: DismissReason; label: string }[] = [
    { reason: 'not_now', label: 'Not now' },
    { reason: 'not_relevant', label: 'Not relevant' },
    { reason: 'already_done', label: 'Already done' },
]

interface DismissMenuProps {
    onDismiss: (reason: DismissReason, note: string) => void
    onClose: () => void
}

/** Reasons to dismiss a card, with an optional note. Closes on a click outside or Escape. */
const DismissMenu = ({ onDismiss, onClose }: DismissMenuProps) => {
    const [note, setNote] = useState('')
    const ref = useRef<HTMLDivElement>(null)

    useEffect(() => {
        const onPointer = (e: PointerEvent) => {
            if (!ref.current?.contains(e.target as Node)) onClose()
        }
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') onClose()
        }
        document.addEventListener('pointerdown', onPointer)
        document.addEventListener('keydown', onKey)
        return () => {
            document.removeEventListener('pointerdown', onPointer)
            document.removeEventListener('keydown', onKey)
        }
    }, [onClose])

    return (
        <div ref={ref} className={styles.dismissMenu} role="menu">
            {REASONS.map(({ reason, label }) => (
                <button
                    key={reason}
                    type="button"
                    role="menuitem"
                    className={styles.dismissAction}
                    onClick={() => onDismiss(reason, note)}
                >
                    {label}
                </button>
            ))}
            <input
                className={styles.dismissNote}
                value={note}
                maxLength={NOTE_MAX_CHARS}
                placeholder="Add a note (optional)"
                aria-label="Note"
                onChange={(e) => setNote(e.target.value)}
            />
        </div>
    )
}

export default DismissMenu
