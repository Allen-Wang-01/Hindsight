import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { getGoalMemory, getGoalMemoryChanges, goalKeys } from '../../api/goals'
import type { MemoryChange } from '../../types/api'
import { formatDateTime } from '../../utils/dates'
import { memoryChangeText } from '../../utils/memoryChangeText'
import ProposalCard from '../Chat/ProposalCard'
import styles from './Goals.module.scss'

function Source({
    sessionId,
    titles,
    suggestionId = null,
}: {
    sessionId: string | null
    titles: Record<string, string | null>
    suggestionId?: string | null
}) {
    if (!sessionId) return <span className={styles.source}>{suggestionId ? 'from a feed card' : 'from panel'}</span>
    if (!(sessionId in titles)) return <span className={styles.source}>from a deleted conversation</span>
    return (
        <Link to={`/c/${sessionId}`} className={`${styles.source} ${styles.sourceLink}`}>
            {titles[sessionId] ?? 'in conversation'}
        </Link>
    )
}

function ChangeRow({
    change,
    names,
    titles,
}: {
    change: MemoryChange
    names: Map<string, string>
    titles: Record<string, string | null>
}) {
    return (
        <li className={styles.activity}>
            <span className={styles.activityDot} aria-hidden="true" />
            <div className={styles.activityBody}>
                <p className={styles.activityText}>
                    {change.kind === 'correction' && <span className={styles.activityKind}>Correction</span>}{' '}
                    {memoryChangeText(change, names)}
                </p>
                <span className={styles.activityMeta}>
                    {formatDateTime(change.occurredAt)} · <Source sessionId={change.sourceSessionId} suggestionId={change.sourceSuggestionId} titles={titles} />
                </span>
            </div>
        </li>
    )
}

function ChangeHistory({ goalId, names }: { goalId: string; names: Map<string, string> }) {
    const { data, isPending, isError, hasNextPage, fetchNextPage, isFetchingNextPage } = useInfiniteQuery({
        queryKey: goalKeys.memoryChanges(goalId),
        queryFn: ({ pageParam }) => getGoalMemoryChanges(goalId, pageParam),
        initialPageParam: undefined as string | undefined,
        getNextPageParam: (last) => last.nextCursor ?? undefined,
    })

    if (isPending) return <p className={styles.emptyNote}>Loading…</p>
    if (isError) return <p className={styles.emptyNote}>Couldn’t load the change history.</p>

    const items = data.pages.flatMap((p) => p.items)
    const titles = Object.assign({}, ...data.pages.map((p) => p.sessionTitles)) as Record<string, string | null>
    if (items.length === 0) return <p className={styles.emptyNote}>No changes yet.</p>

    return (
        <>
            <ol className={styles.activities}>
                {items.map((change) => (
                    <ChangeRow key={change.id} change={change} names={names} titles={titles} />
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

interface MemoryTabProps {
    goalId: string
    /** Titles of the goal's milestones, todos and blockers, by id. */
    names: Map<string, string>
}

/** What the agent remembers about the goal: pending changes, the dossier it reads, and how it got there. */
const MemoryTab = ({ goalId, names }: MemoryTabProps) => {
    const { data, isPending, isError } = useQuery({
        queryKey: goalKeys.memory(goalId),
        queryFn: () => getGoalMemory(goalId),
    })

    if (isPending) return <p className={styles.emptyNote}>Loading…</p>
    if (isError) return <p className={styles.emptyNote}>Couldn’t load what the agent remembers.</p>

    const pending = data.proposals.filter((p) => p.status === 'pending')
    const past = data.proposals.filter((p) => p.status !== 'pending')

    return (
        <div className={styles.sections}>
            {pending.length > 0 && (
                <section className={styles.section}>
                    <h2 className={styles.sectionTitle}>Waiting for your confirmation</h2>
                    <div className={styles.proposalList}>
                        {pending.map((p) => (
                            <ProposalCard key={p.id} proposal={p} />
                        ))}
                    </div>
                </section>
            )}

            <section className={styles.section}>
                <h2 className={styles.sectionTitle}>What the agent knows</h2>
                <details className={styles.dossier} open>
                    <summary>Dossier as the agent reads it · version {data.version}</summary>
                    <pre className={styles.dossierText}>{data.rendered}</pre>
                </details>
            </section>

            <section className={styles.section}>
                <h2 className={styles.sectionTitle}>Change history</h2>
                <ChangeHistory goalId={goalId} names={names} />
            </section>

            {past.length > 0 && (
                <section className={styles.section}>
                    <h2 className={styles.sectionTitle}>Past proposals</h2>
                    <div className={styles.proposalList}>
                        {past.map((p) => (
                            <div key={p.id}>
                                <ProposalCard proposal={p} />
                                <p className={styles.activityMeta}>
                                    Proposed {formatDateTime(p.proposedAt)} ·{' '}
                                    <Source sessionId={p.sessionId} titles={data.sessionTitles} />
                                </p>
                            </div>
                        ))}
                    </div>
                </section>
            )}
        </div>
    )
}

export default MemoryTab
