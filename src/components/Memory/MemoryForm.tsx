import { useId, useState, type FormEvent } from 'react'
import dayjs from 'dayjs'
import type { UserMemoryInput, UserMemoryKind } from '../../types/api'
import styles from './Memory.module.scss'

const KIND_OPTIONS: { value: UserMemoryKind; label: string }[] = [
    { value: 'preference', label: 'Preference' },
    { value: 'fact', label: 'Fact' },
    { value: 'context', label: 'Current context' },
]

interface MemoryFormProps {
    initial?: UserMemoryInput
    maxLength: number
    submitLabel: string
    pending: boolean
    /** Resolves when saved; the form stays open if it rejects. */
    onSubmit: (input: UserMemoryInput) => Promise<unknown>
    onCancel: () => void
}

/** Add or edit one memory: kind, text and an optional last day. */
const MemoryForm = ({ initial, maxLength, submitLabel, pending, onSubmit, onCancel }: MemoryFormProps) => {
    const id = useId()
    const [kind, setKind] = useState<UserMemoryKind>(initial?.kind ?? 'preference')
    const [content, setContent] = useState(initial?.content ?? '')
    const [validUntil, setValidUntil] = useState(initial?.validUntil ?? '')

    // An expired memory keeps its past date unless the user changes it.
    const today = dayjs().format('YYYY-MM-DD')
    const minDate = initial?.validUntil && initial.validUntil < today ? initial.validUntil : today

    const length = Array.from(content.trim()).length
    const tooLong = length > maxLength
    const canSave = length > 0 && !tooLong && !pending

    const submit = (e: FormEvent) => {
        e.preventDefault()
        if (!canSave) return
        onSubmit({ kind, content: content.trim(), validUntil: validUntil || null }).catch(() => {
            // The error is shown as a toast; keep the form open.
        })
    }

    return (
        <form className={styles.form} onSubmit={submit}>
            <div className={styles.formRow}>
                <label className={styles.field} htmlFor={`${id}-kind`}>
                    <span className={styles.fieldLabel}>Kind</span>
                    <select
                        id={`${id}-kind`}
                        className={styles.input}
                        value={kind}
                        onChange={(e) => setKind(e.target.value as UserMemoryKind)}
                    >
                        {KIND_OPTIONS.map((o) => (
                            <option key={o.value} value={o.value}>
                                {o.label}
                            </option>
                        ))}
                    </select>
                </label>
                <label className={styles.field} htmlFor={`${id}-until`}>
                    <span className={styles.fieldLabel}>Until (optional)</span>
                    <input
                        id={`${id}-until`}
                        type="date"
                        className={styles.input}
                        value={validUntil}
                        min={minDate}
                        onChange={(e) => setValidUntil(e.target.value)}
                    />
                </label>
            </div>
            <label className={styles.field} htmlFor={`${id}-content`}>
                <span className={styles.fieldLabel}>What to remember</span>
                <textarea
                    id={`${id}-content`}
                    className={`${styles.input} ${styles.textarea}`}
                    value={content}
                    rows={2}
                    autoFocus
                    onChange={(e) => setContent(e.target.value)}
                />
                <span className={`${styles.counter} ${tooLong ? styles.counterOver : ''}`}>
                    {length} / {maxLength}
                </span>
            </label>
            <div className={styles.actions}>
                <button type="submit" className={styles.primary} disabled={!canSave}>
                    {pending ? 'Saving…' : submitLabel}
                </button>
                <button type="button" className={styles.button} onClick={onCancel} disabled={pending}>
                    Cancel
                </button>
            </div>
        </form>
    )
}

export default MemoryForm
