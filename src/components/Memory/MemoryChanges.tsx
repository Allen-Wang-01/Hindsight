import { useInfiniteQuery } from '@tanstack/react-query'
import { getUserMemoryChanges, userMemoryKeys } from '../../api/userMemory'
import { formatDateTime } from '../../utils/dates'
import { userMemoryChangeText } from '../../utils/userMemoryChangeText'
import MemorySource from './MemorySource'
import styles from './Memory.module.scss'

/** Every change to the user's memories, newest first. */
const MemoryChanges = () => {
    const { data, isPending, isError, hasNextPage, fetchNextPage, isFetchingNextPage } = useInfiniteQuery({
        queryKey: userMemoryKeys.changes,
        queryFn: ({ pageParam }) => getUserMemoryChanges(pageParam),
        initialPageParam: undefined as string | undefined,
        getNextPageParam: (last) => last.nextCursor ?? undefined,
    })

    if (isPending) return <p className={styles.note}>Loading…</p>
    if (isError) return <p className={styles.note}>Couldn’t load the change history.</p>

    const items = data.pages.flatMap((p) => p.items)
    const titles = Object.assign({}, ...data.pages.map((p) => p.sessionTitles)) as Record<string, string | null>
    if (items.length === 0) return <p className={styles.note}>No changes yet.</p>

    return (
        <>
            <ol className={styles.changes}>
                {items.map((change) => (
                    <li key={change.id} className={styles.change}>
                        <p className={styles.changeText}>{userMemoryChangeText(change)}</p>
                        <span className={styles.meta}>
                            {formatDateTime(change.occurredAt)} ·{' '}
                            <MemorySource sessionId={change.sourceSessionId} titles={titles} />
                        </span>
                    </li>
                ))}
            </ol>
            {hasNextPage && (
                <button
                    type="button"
                    className={`${styles.button} ${styles.loadMore}`}
                    onClick={() => void fetchNextPage()}
                    disabled={isFetchingNextPage}
                >
                    {isFetchingNextPage ? 'Loading…' : 'Load more'}
                </button>
            )}
        </>
    )
}

export default MemoryChanges
