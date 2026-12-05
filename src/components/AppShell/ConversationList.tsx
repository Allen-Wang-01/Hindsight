import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { NavLink } from 'react-router-dom'
import { conversationKeys, listConversations } from '../../api/conversations'
import { useDebouncedValue } from '../../hooks/useDebouncedValue'
import type { ConversationSummary } from '../../types/api'
import styles from './AppShell.module.scss'

const DAY_MS = 24 * 60 * 60 * 1000

type Group = { label: string; items: ConversationSummary[] }

/** Today / Previous 7 days / Older, by last message in the browser's time zone. */
function groupByRecency(sessions: ConversationSummary[]): Group[] {
    const startOfToday = new Date()
    startOfToday.setHours(0, 0, 0, 0)
    const groups: Group[] = [
        { label: 'Today', items: [] },
        { label: 'Previous 7 days', items: [] },
        { label: 'Older', items: [] },
    ]
    for (const session of sessions) {
        const at = new Date(session.lastMessageAt ?? session.createdAt).getTime()
        if (at >= startOfToday.getTime()) groups[0]!.items.push(session)
        else if (at >= startOfToday.getTime() - 7 * DAY_MS) groups[1]!.items.push(session)
        else groups[2]!.items.push(session)
    }
    return groups.filter((g) => g.items.length > 0)
}

const ConversationList = () => {
    const [query, setQuery] = useState('')
    const search = useDebouncedValue(query.trim(), 300)

    const { data, isPending, isError } = useQuery({
        queryKey: conversationKeys.list(search),
        queryFn: () => listConversations(search),
        placeholderData: keepPreviousData,
    })

    return (
        <section className={styles.history} aria-label="Conversations">
            <input
                type="search"
                className={styles.search}
                placeholder="Search conversations"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
            />
            <div className={styles.historyScroll}>
                {isPending && <p className={styles.historyNote}>Loading…</p>}
                {isError && <p className={styles.historyNote}>Couldn't load conversations.</p>}
                {data && data.length === 0 && (
                    <p className={styles.historyNote}>{search ? 'No matches.' : 'No conversations yet.'}</p>
                )}
                {data &&
                    groupByRecency(data).map((group) => (
                        <div key={group.label} className={styles.historyGroup}>
                            <h3 className={styles.historyLabel}>{group.label}</h3>
                            <ul className={styles.historyItems}>
                                {group.items.map((session) => (
                                    <li key={session.id}>
                                        <NavLink
                                            to={`/c/${session.id}`}
                                            className={({ isActive }) =>
                                                isActive ? `${styles.historyItem} ${styles.active}` : styles.historyItem
                                            }
                                        >
                                            {session.title ?? 'New conversation'}
                                        </NavLink>
                                    </li>
                                ))}
                            </ul>
                        </div>
                    ))}
            </div>
        </section>
    )
}

export default ConversationList
