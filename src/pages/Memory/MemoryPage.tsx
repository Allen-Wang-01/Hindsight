import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { listUserMemory, userMemoryKeys } from '../../api/userMemory'
import MemoryChanges from '../../components/Memory/MemoryChanges'
import MemoryForm from '../../components/Memory/MemoryForm'
import MemoryItem from '../../components/Memory/MemoryItem'
import { useUserMemoryActions } from '../../hooks/useUserMemoryActions'
import type { UserMemory, UserMemoryKind, UserMemoryList } from '../../types/api'
import pageStyles from '../../styles/Page.module.scss'
import styles from '../../components/Memory/Memory.module.scss'

const GROUPS: { kind: UserMemoryKind; title: string }[] = [
    { kind: 'preference', title: 'Preferences' },
    { kind: 'fact', title: 'Facts' },
    { kind: 'context', title: 'Current context' },
]

function MemoryList({ memories, data }: { memories: UserMemory[]; data: UserMemoryList }) {
    return (
        <ul className={styles.list}>
            {memories.map((m) => (
                <MemoryItem key={m.id} memory={m} titles={data.sessionTitles} maxLength={data.limits.maxLength} />
            ))}
        </ul>
    )
}

/** What the agent remembers about the user across goals and conversations. */
const MemoryPage = () => {
    const { data, isPending, isError } = useQuery({ queryKey: userMemoryKeys.list, queryFn: listUserMemory })
    const [adding, setAdding] = useState(false)
    const { add } = useUserMemoryActions()

    const full = data ? data.limits.validCount >= data.limits.maxMemories : false

    return (
        <section className={pageStyles.page}>
            <h1 className={pageStyles.title}>Memory</h1>
            <p className={pageStyles.subtitle}>
                What the agent remembers about you in every conversation. Things about one goal live in that goal.
            </p>

            {isPending && <p className={styles.note}>Loading…</p>}
            {isError && <p className={styles.note}>Couldn’t load your memory.</p>}

            {data && (
                <div className={styles.sections}>
                    <div className={styles.toolbar}>
                        <span className={styles.count}>
                            {data.limits.validCount} / {data.limits.maxMemories} remembered
                        </span>
                        {!adding && (
                            <button
                                type="button"
                                className={styles.primary}
                                disabled={full}
                                onClick={() => setAdding(true)}
                            >
                                Add
                            </button>
                        )}
                    </div>
                    {full && !adding && (
                        <p className={styles.note}>Memory is full. Delete or edit an old one to add more.</p>
                    )}
                    {adding && (
                        <MemoryForm
                            maxLength={data.limits.maxLength}
                            submitLabel="Add"
                            pending={add.isPending}
                            onCancel={() => setAdding(false)}
                            onSubmit={async (input) => {
                                await add.mutateAsync(input)
                                setAdding(false)
                            }}
                        />
                    )}

                    {data.valid.length === 0 && !adding && (
                        <p className={styles.note}>
                            Nothing yet. Tell the agent something about yourself, like when you work best, or add it
                            here.
                        </p>
                    )}

                    {GROUPS.map(({ kind, title }) => {
                        const memories = data.valid.filter((m) => m.kind === kind)
                        if (memories.length === 0) return null
                        return (
                            <section key={kind} className={styles.section}>
                                <h2 className={styles.sectionTitle}>{title}</h2>
                                <MemoryList memories={memories} data={data} />
                            </section>
                        )
                    })}

                    {data.expired.length > 0 && (
                        <details className={styles.collapsed}>
                            <summary>Expired ({data.expired.length})</summary>
                            <p className={styles.note}>Past their end date, so the agent no longer sees them.</p>
                            <MemoryList memories={data.expired} data={data} />
                        </details>
                    )}

                    {data.archived.length > 0 && (
                        <details className={styles.collapsed}>
                            <summary>Forgotten by the agent ({data.archived.length})</summary>
                            <p className={styles.note}>The agent stopped using these. Restore one to bring it back.</p>
                            <MemoryList memories={data.archived} data={data} />
                        </details>
                    )}

                    <section className={styles.section}>
                        <h2 className={styles.sectionTitle}>Change history</h2>
                        <MemoryChanges />
                    </section>
                </div>
            )}
        </section>
    )
}

export default MemoryPage
