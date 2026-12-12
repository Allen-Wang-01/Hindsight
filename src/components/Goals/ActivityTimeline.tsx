import { useInfiniteQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { getGoalActivity, goalKeys } from '../../api/goals'
import type { ActivityItem, ProgressEvent } from '../../types/api'
import { formatDateTime } from '../../utils/dates'
import { memoryChangeText } from '../../utils/memoryChangeText'
import styles from './Goals.module.scss'

const PROGRESS_KIND_LABELS: Record<ProgressEvent['kind'], string> = {
    progress: 'Progress',
    todo_done: 'Todo done',
    milestone_done: 'Milestone done',
}

function Source({ sessionId, suggestionId }: { sessionId: string | null; suggestionId: string | null }) {
    if (!sessionId) return <span className={styles.source}>{suggestionId ? 'from a feed card' : 'from panel'}</span>
    return (
        <Link to={`/c/${sessionId}`} className={`${styles.source} ${styles.sourceLink}`}>
            in conversation
        </Link>
    )
}

function ActivityRow({ item, names }: { item: ActivityItem; names: Map<string, string> }) {
    const isProgress = item.type === 'progress'
    const sessionId = isProgress ? item.event.sourceSessionId : item.change.sourceSessionId
    const suggestionId = isProgress ? item.event.sourceSuggestionId : item.change.sourceSuggestionId
    return (
        <li className={`${styles.activity} ${isProgress ? styles.activityProgress : ''}`}>
            <span className={styles.activityDot} aria-hidden="true" />
            <div className={styles.activityBody}>
                {isProgress ? (
                    <p className={styles.activityText}>
                        <span className={styles.activityKind}>{PROGRESS_KIND_LABELS[item.event.kind]}</span> {item.event.summary}
                    </p>
                ) : (
                    <p className={styles.activityText}>{memoryChangeText(item.change, names)}</p>
                )}
                <span className={styles.activityMeta}>
                    {formatDateTime(item.occurredAt)} · <Source sessionId={sessionId} suggestionId={suggestionId} />
                </span>
            </div>
        </li>
    )
}

interface ActivityTimelineProps {
    goalId: string
    /** Titles of the goal's milestones, todos and blockers, by id. */
    names: Map<string, string>
}

const ActivityTimeline = ({ goalId, names }: ActivityTimelineProps) => {
    const { data, isPending, isError, hasNextPage, fetchNextPage, isFetchingNextPage } = useInfiniteQuery({
        queryKey: goalKeys.activity(goalId),
        queryFn: ({ pageParam }) => getGoalActivity(goalId, pageParam),
        initialPageParam: undefined as string | undefined,
        getNextPageParam: (last) => last.nextCursor ?? undefined,
    })

    if (isPending) return <p className={styles.emptyNote}>Loading…</p>
    if (isError) return <p className={styles.emptyNote}>Couldn’t load activity.</p>

    const items = data.pages.flatMap((p) => p.items)
    if (items.length === 0) return <p className={styles.emptyNote}>No activity yet.</p>

    return (
        <>
            <ol className={styles.activities}>
                {items.map((item) => (
                    <ActivityRow key={`${item.type}-${item.id}`} item={item} names={names} />
                ))}
            </ol>
            {hasNextPage && (
                <button
                    type="button"
                    className={styles.loadMore}
                    onClick={() => void fetchNextPage()}
                    disabled={isFetchingNextPage}
                >
                    {isFetchingNextPage ? 'Loading…' : 'Load more'}
                </button>
            )}
        </>
    )
}

export default ActivityTimeline
