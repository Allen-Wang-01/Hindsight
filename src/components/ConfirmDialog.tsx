import { useEffect, useId } from 'react'
import { createPortal } from 'react-dom'
import styles from './ConfirmDialog.module.scss'

interface ConfirmDialogProps {
    title: string
    message: string
    confirmLabel: string
    /** Shown on the confirm button while the action runs. */
    pendingLabel: string
    pending: boolean
    /** Styles the confirm button as destructive. */
    danger?: boolean
    onConfirm: () => void
    onCancel: () => void
}

/** A centered confirmation over a dimmed page. Escape or a click outside cancels, except while pending. */
const ConfirmDialog = ({
    title,
    message,
    confirmLabel,
    pendingLabel,
    pending,
    danger = false,
    onConfirm,
    onCancel,
}: ConfirmDialogProps) => {
    const id = useId()

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape' && !pending) onCancel()
        }
        document.addEventListener('keydown', onKey)
        return () => document.removeEventListener('keydown', onKey)
    }, [pending, onCancel])

    return createPortal(
        <div
            className={styles.backdrop}
            onClick={(e) => {
                if (e.target === e.currentTarget && !pending) onCancel()
            }}
        >
            <div
                className={styles.dialog}
                role="alertdialog"
                aria-modal="true"
                aria-labelledby={`${id}-title`}
                aria-describedby={`${id}-message`}
            >
                <h2 id={`${id}-title`} className={styles.title}>
                    {title}
                </h2>
                <p id={`${id}-message`} className={styles.message}>
                    {message}
                </p>
                <div className={styles.actions}>
                    <button type="button" className={styles.cancel} autoFocus disabled={pending} onClick={onCancel}>
                        Cancel
                    </button>
                    <button
                        type="button"
                        className={danger ? styles.danger : styles.confirm}
                        disabled={pending}
                        onClick={onConfirm}
                    >
                        {pending ? pendingLabel : confirmLabel}
                    </button>
                </div>
            </div>
        </div>,
        document.body,
    )
}

export default ConfirmDialog
