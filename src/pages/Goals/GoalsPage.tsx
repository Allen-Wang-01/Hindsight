import { useQuery } from '@tanstack/react-query'
import { Link, useSearchParams } from 'react-router-dom'
import { goalKeys, listGoals } from '../../api/goals'
import GoalCard from '../../components/Goals/GoalCard'
import type { GoalLifecycle } from '../../types/api'
import pageStyles from '../../styles/Page.module.scss'
import styles from '../../components/Goals/Goals.module.scss'

const TABS: { value: GoalLifecycle; label: string }[] = [
    { value: 'active', label: 'Active' },
    { value: 'completed', label: 'Completed' },
    { value: 'archived', label: 'Archived' },
]

const EMPTY: Record<GoalLifecycle, string> = {
    active: 'No active goals yet.',
    completed: 'No completed goals yet.',
    archived: 'No archived goals.',
}

const GoalsPage = () => {
    const [params, setParams] = useSearchParams()
    const raw = params.get('show')
    const lifecycle: GoalLifecycle = TABS.some((t) => t.value === raw) ? (raw as GoalLifecycle) : 'active'

    const { data, isPending, isError } = useQuery({
        queryKey: goalKeys.list(lifecycle),
        queryFn: () => listGoals(lifecycle),
    })

    return (
        <section className={pageStyles.page}>
            <h1 className={pageStyles.title}>Goals</h1>
            <div className={styles.tabs} role="tablist">
                {TABS.map((tab) => (
                    <button
                        key={tab.value}
                        type="button"
                        role="tab"
                        aria-selected={tab.value === lifecycle}
                        className={`${styles.tab} ${tab.value === lifecycle ? styles.tabActive : ''}`}
                        onClick={() => setParams(tab.value === 'active' ? {} : { show: tab.value }, { replace: true })}
                    >
                        {tab.label}
                    </button>
                ))}
            </div>

            {isPending && <p className={styles.emptyNote}>Loading…</p>}
            {isError && <p className={styles.emptyNote}>Couldn’t load your goals.</p>}
            {data && data.length === 0 && (
                <div className={styles.emptyState}>
                    <p>{EMPTY[lifecycle]}</p>
                    {lifecycle === 'active' && (
                        <Link to="/home" className={styles.primaryButton}>
                            Start one in chat
                        </Link>
                    )}
                </div>
            )}
            {data && data.length > 0 && (
                <div className={styles.grid}>
                    {data.map((card) => (
                        <GoalCard key={card.goal.id} card={card} />
                    ))}
                </div>
            )}
        </section>
    )
}

export default GoalsPage
