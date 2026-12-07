import { useState } from 'react'
import { useUserMemoryActions } from '../../hooks/useUserMemoryActions'
import type { UserMemory, UserMemoryInput } from '../../types/api'
import { formatDate, formatDateTime } from '../../utils/dates'
import MemoryForm from './MemoryForm'
import MemorySource from './MemorySource'
import styles from './Memory.module.scss'

interface MemoryItemProps {
    memory: UserMemory
    titles: Record<string, string | null>
    maxLength: number
}

/** Only the fields that differ, so an unchanged past end date is not sent again. */
function changedFields(memory: UserMemory, input: UserMemoryInput): Partial<UserMemoryInput> {
    const patch: Partial<UserMemoryInput> = {}
    if (input.kind !== memory.kind) patch.kind = input.kind
    if (input.content !== memory.content) patch.content = input.content
    if (input.validUntil !== memory.validUntil) patch.validUntil = input.validUntil
    return patch
}

/** One memory: view, inline edit, delete with confirmation; archived ones can be restored. */
const MemoryItem = ({ memory, titles, maxLength }: MemoryItemProps) => {
    const [mode, setMode] = useState<'view' | 'edit' | 'confirmDelete'>('view')
    const { update, restore, remove } = useUserMemoryActions()
    const archived = memory.status === 'archived'

    if (mode === 'edit') {
        return (
            <li className={styles.item}>
                <MemoryForm
                    initial={{ kind: memory.kind, content: memory.content, validUntil: memory.validUntil }}
                    maxLength={maxLength}
                    submitLabel="Save"
                    pending={update.isPending}
                    onCancel={() => setMode('view')}
                    onSubmit={async (input) => {
                        const patch = changedFields(memory, input)
                        if (Object.keys(patch).length > 0) await update.mutateAsync({ memoryId: memory.id, patch })
                        setMode('view')
                    }}
                />
            </li>
        )
    }

    return (
        <li className={styles.item}>
            <p className={styles.content}>{memory.content}</p>
            <p className={styles.meta}>
                {memory.validUntil && <>until {formatDate(memory.validUntil)} · </>}
                <MemorySource sessionId={memory.sourceSessionId} titles={titles} /> ·{' '}
                {formatDateTime(memory.updatedAt)}
            </p>

            {mode === 'confirmDelete' ? (
                <div className={styles.confirm}>
                    <p className={styles.confirmText}>
                        Delete this for good? It can’t be restored, and its text is removed from the history.
                        Conversations where you said it still contain your words.
                    </p>
                    <div className={styles.actions}>
                        <button
                            type="button"
                            className={styles.danger}
                            disabled={remove.isPending}
                            onClick={() => remove.mutate(memory.id)}
                        >
                            {remove.isPending ? 'Deleting…' : 'Delete'}
                        </button>
                        <button type="button" className={styles.button} onClick={() => setMode('view')}>
                            Keep it
                        </button>
                    </div>
                </div>
            ) : (
                <div className={styles.actions}>
                    {archived ? (
                        <button
                            type="button"
                            className={styles.button}
                            disabled={restore.isPending}
                            onClick={() => restore.mutate(memory.id)}
                        >
                            {restore.isPending ? 'Restoring…' : 'Restore'}
                        </button>
                    ) : (
                        <button type="button" className={styles.button} onClick={() => setMode('edit')}>
                            Edit
                        </button>
                    )}
                    <button type="button" className={styles.button} onClick={() => setMode('confirmDelete')}>
                        Delete
                    </button>
                </div>
            )}
        </li>
    )
}

export default MemoryItem
