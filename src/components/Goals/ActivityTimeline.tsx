import { useInfiniteQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { getGoalActivity, goalKeys } from '../../api/goals'
import type { ActivityItem, MemoryChange, ProgressEvent } from '../../types/api'
import { formatDateTime } from '../../utils/dates'
import styles from './Goals.module.scss'

const PROGRESS_KIND_LABELS: Record<ProgressEvent['kind'], string> = {
    progress: 'Progress',
    todo_done: 'Todo done',
    milestone_done: 'Milestone done',
}

const FIELD_LABELS: Record<string, string> = {
    dueDate: 'due date',
    successCriteria: 'success criteria',
    milestoneId: 'milestone',
    occurrenceCount: 'times raised',
}

function fieldLabel(field: string): string {
    return FIELD_LABELS[field] ?? field
}

function valueText(value: unknown): string {
    if (value === null || value === undefined || value === '') return 'none'
    if (typeof value === 'string') return value.length > 80 ? `${value.slice(0, 79)}…` : value
    if (typeof value === 'number' || typeof value === 'boolean') return String(value)
    return 'updated'
}

/** The title a create change carried, if any. */
function createdTitle(change: MemoryChange): string | null {
    const value = change.newValue as { title?: unknown } | null
    return value && typeof value.title === 'string' ? value.title : null
}

function changeText(change: MemoryChange, names: Map<string, string>): string {
    const name = createdTitle(change) ?? names.get(change.entityId) ?? null
    const subject = change.entity === 'goal' ? 'goal' : name ? `${change.entity} “${name}”` : change.entity

    if (change.kind === 'create') return change.entity === 'goal' ? 'Created the goal' : `Added ${subject}`
    if (change.kind === 'archive') return `Archived ${subject}`
    if (change.field === 'milestoneOrder') return 'Reordered milestones'
    if (change.field === 'todoOrder') return 'Reordered todos'
    const verb = change.kind === 'correction' ? 'Corrected' : 'Changed'
    if (!change.field) return `${verb} ${subject}`
    return `${verb} ${subject} ${fieldLabel(change.field)}: ${valueText(change.oldValue)} → ${valueText(change.newValue)}`
}

function Source({ sessionId }: { sessionId: string | null }) {
    if (!sessionId) return <span className={styles.source}>from panel</span>
    return (
        <Link to={`/c/${sessionId}`} className={`${styles.source} ${styles.sourceLink}`}>
            in conversation
        </Link>
    )
}

function ActivityRow({ item, names }: { item: ActivityItem; names: Map<string, string> }) {
    const isProgress = item.type === 'progress'
    const sessionId = isProgress ? item.event.sourceSessionId : item.change.sourceSessionId
    return (
        <li className={`${styles.activity} ${isProgress ? styles.activityProgress : ''}`}>
            <span className={styles.activityDot} aria-hidden="true" />
            <div className={styles.activityBody}>
                {isProgress ? (
                    <p className={styles.activityText}>
                        <span className={styles.activityKind}>{PROGRESS_KIND_LABELS[item.event.kind]}</span> {item.event.summary}
                    </p>
                ) : (
                    <p className={styles.activityText}>{changeText(item.change, names)}</p>
                )}
                <span className={styles.activityMeta}>
                    {formatDateTime(item.occurredAt)} · <Source sessionId={sessionId} />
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
