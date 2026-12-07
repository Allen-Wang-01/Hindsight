import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import toast from 'react-hot-toast'
import { NavLink, useLocation, useNavigate } from 'react-router-dom'
import { conversationKeys, deleteConversation, renameConversation } from '../../api/conversations'
import type { ConversationSummary } from '../../types/api'
import { getApiErrorMessage } from '../../utils/apiErrorMessage'
import styles from './AppShell.module.scss'

const TITLE_MAX_CHARS = 60

type Mode = 'view' | 'menu' | 'rename' | 'confirmDelete'

/** One conversation in the sidebar: link, full title on hover, and a menu to rename or delete it. */
const ConversationItem = ({ session }: { session: ConversationSummary }) => {
    const title = session.title ?? 'New conversation'
    const [mode, setMode] = useState<Mode>('view')
    const [draft, setDraft] = useState(title)
    const itemRef = useRef<HTMLLIElement>(null)
    const queryClient = useQueryClient()
    const navigate = useNavigate()
    const location = useLocation()

    // Close the menu on a click outside the item or Escape.
    useEffect(() => {
        if (mode !== 'menu') return
        const onPointer = (e: PointerEvent) => {
            if (!itemRef.current?.contains(e.target as Node)) setMode('view')
        }
        const onKey = (e: globalThis.KeyboardEvent) => {
            if (e.key === 'Escape') setMode('view')
        }
        document.addEventListener('pointerdown', onPointer)
        document.addEventListener('keydown', onKey)
        return () => {
            document.removeEventListener('pointerdown', onPointer)
            document.removeEventListener('keydown', onKey)
        }
    }, [mode])

    const rename = useMutation({
        mutationFn: (next: string) => renameConversation(session.id, next),
        onSuccess: () => setMode('view'),
        onError: (err) => toast.error(getApiErrorMessage(err, 'Could not rename the conversation.', 'error')),
        onSettled: () => void queryClient.invalidateQueries({ queryKey: conversationKeys.all }),
    })

    const remove = useMutation({
        mutationFn: () => deleteConversation(session.id),
        onSuccess: () => {
            if (location.pathname === `/c/${session.id}`) navigate('/home', { replace: true })
            queryClient.removeQueries({ queryKey: conversationKeys.detail(session.id) })
            void queryClient.invalidateQueries({ queryKey: ['conversations', 'list'] })
        },
        onError: (err) => {
            toast.error(getApiErrorMessage(err, 'Could not delete the conversation.', 'error'))
            setMode('view')
        },
    })

    const startRename = () => {
        setDraft(title)
        setMode('rename')
    }

    const saveRename = () => {
        const next = draft.trim()
        if (!next || next === session.title) {
            setMode('view')
            return
        }
        rename.mutate(next)
    }

    const onRenameKey = (e: KeyboardEvent<HTMLInputElement>) => {
        if (e.key === 'Enter') {
            e.preventDefault()
            saveRename()
        } else if (e.key === 'Escape') {
            setMode('view')
        }
    }

    if (mode === 'rename') {
        return (
            <li ref={itemRef} className={styles.historyRow}>
                <input
                    className={styles.renameInput}
                    value={draft}
                    maxLength={TITLE_MAX_CHARS}
                    autoFocus
                    disabled={rename.isPending}
                    aria-label="Conversation title"
                    onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={onRenameKey}
                    onBlur={() => {
                        if (!rename.isPending) setMode('view')
                    }}
                />
            </li>
        )
    }

    return (
        <li ref={itemRef} className={styles.historyRow}>
            <div className={styles.historyLine}>
                <NavLink
                    to={`/c/${session.id}`}
                    title={title}
                    className={({ isActive }) =>
                        isActive ? `${styles.historyItem} ${styles.active}` : styles.historyItem
                    }
                >
                    {title}
                </NavLink>
                <button
                    type="button"
                    className={`${styles.itemMenuButton} ${mode === 'menu' ? styles.itemMenuOpen : ''}`}
                    aria-label={`Options for ${title}`}
                    aria-haspopup="menu"
                    aria-expanded={mode === 'menu'}
                    onClick={() => setMode(mode === 'menu' ? 'view' : 'menu')}
                >
                    ⋯
                </button>
            </div>

            {mode === 'menu' && (
                <div className={styles.itemMenu} role="menu">
                    <button type="button" role="menuitem" className={styles.itemMenuAction} onClick={startRename}>
                        Rename
                    </button>
                    <button
                        type="button"
                        role="menuitem"
                        className={`${styles.itemMenuAction} ${styles.itemMenuDanger}`}
                        onClick={() => setMode('confirmDelete')}
                    >
                        Delete
                    </button>
                </div>
            )}

            {mode === 'confirmDelete' && (
                <div className={styles.deleteConfirm}>
                    <p className={styles.deleteConfirmText}>
                        Delete this conversation? This can’t be undone. Progress and memories saved from it stay.
                    </p>
                    <div className={styles.deleteConfirmActions}>
                        <button
                            type="button"
                            className={styles.deleteButton}
                            disabled={remove.isPending}
                            onClick={() => remove.mutate()}
                        >
                            {remove.isPending ? 'Deleting…' : 'Delete'}
                        </button>
                        <button
                            type="button"
                            className={styles.cancelButton}
                            disabled={remove.isPending}
                            onClick={() => setMode('view')}
                        >
                            Cancel
                        </button>
                    </div>
                </div>
            )}
        </li>
    )
}

export default ConversationItem
