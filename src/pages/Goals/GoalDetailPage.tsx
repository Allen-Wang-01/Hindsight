import { useQuery } from '@tanstack/react-query'
import axios from 'axios'
import { useMemo } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { getGoal, goalKeys } from '../../api/goals'
import ActivityTimeline from '../../components/Goals/ActivityTimeline'
import MemoryTab from '../../components/Goals/MemoryTab'
import BlockerList from '../../components/Goals/BlockerList'
import MilestoneTimeline from '../../components/Goals/MilestoneTimeline'
import NotesPanel from '../../components/Goals/NotesPanel'
import ProgressBar from '../../components/Goals/ProgressBar'
import StatusBadge from '../../components/Goals/StatusBadge'
import TodoList from '../../components/Goals/TodoList'
import type { GoalDetail } from '../../types/api'
import { formatDate } from '../../utils/dates'
import { mainReason, nextStepText, TYPE_LABELS } from '../../utils/goalStatusText'
import { PRELOAD_PARAM } from '../Home/HomePage'
import pageStyles from '../../styles/Page.module.scss'
import styles from '../../components/Goals/Goals.module.scss'

type Tab = 'overview' | 'notes' | 'activity' | 'memory'

const TABS: { value: Tab; label: string }[] = [
    { value: 'overview', label: 'Overview' },
    { value: 'notes', label: 'Notes' },
    { value: 'activity', label: 'Activity' },
    { value: 'memory', label: 'Memory' },
]

function tabOf(raw: string | null): Tab {
    return raw === 'notes' || raw === 'activity' || raw === 'memory' ? raw : 'overview'
}

const ABOUT_FIELDS: { key: 'description' | 'motivation' | 'successCriteria' | 'baseline'; label: string }[] = [
    { key: 'description', label: 'Description' },
    { key: 'motivation', label: 'Why it matters' },
    { key: 'successCriteria', label: 'Done when' },
    { key: 'baseline', label: 'Starting point' },
]

/** Titles of everything the activity timeline may refer to, by id. */
function namesOf(detail: GoalDetail): Map<string, string> {
    return new Map(
        [...detail.milestones, ...detail.openTodos, ...detail.doneTodos, ...detail.openBlockers].map((x) => [x.id, x.title]),
    )
}

const GoalDetailPage = () => {
    const { goalId = '' } = useParams()
    const [params, setParams] = useSearchParams()
    const tab = tabOf(params.get('tab'))

    const { data, isPending, isError, error } = useQuery({
        queryKey: goalKeys.detail(goalId),
        queryFn: () => getGoal(goalId),
    })
    const names = useMemo(() => (data ? namesOf(data) : new Map<string, string>()), [data])

    if (isPending) {
        return (
            <section className={pageStyles.page}>
                <p className={styles.emptyNote}>Loading…</p>
            </section>
        )
    }
    if (isError) {
        const notFound = axios.isAxiosError(error) && error.response?.status === 404
        return (
            <section className={pageStyles.page}>
                <p className={styles.emptyNote}>{notFound ? 'This goal doesn’t exist.' : 'Couldn’t load this goal.'}</p>
                <Link to="/goals">Back to goals</Link>
            </section>
        )
    }

    const { goal, status } = data
    const reason = mainReason(status)
    const next = nextStepText(data.nextStep)
    const editable = goal.lifecycle === 'active'
    const about = ABOUT_FIELDS.filter((f) => goal[f.key])

    return (
        <section className={pageStyles.page}>
            <Link to="/goals" className={styles.back}>
                ← Goals
            </Link>

            <header className={styles.detailHeader}>
                <div className={styles.detailHeading}>
                    <div className={styles.cardTop}>
                        <span className={styles.typeTag}>{TYPE_LABELS[goal.type]}</span>
                        <StatusBadge status={status.status} />
                    </div>
                    <h1 className={pageStyles.title}>{goal.title}</h1>
                    {reason && <p className={styles.reason}>{reason}</p>}
                </div>
                <Link to={`/home?${PRELOAD_PARAM}=${goal.id}`} className={styles.primaryButton}>
                    Discuss in chat
                </Link>
            </header>

            <div className={styles.summary}>
                <ProgressBar progress={data.milestoneProgress} />
                <dl className={styles.facts}>
                    <div>
                        <dt>Due</dt>
                        <dd>{goal.dueDate ? formatDate(goal.dueDate) : 'No due date'}</dd>
                    </div>
                    <div>
                        <dt>Next step</dt>
                        <dd>{next ?? 'Nothing planned'}</dd>
                    </div>
                </dl>
            </div>

            <div className={styles.tabs} role="tablist">
                {TABS.map(({ value, label }) => (
                    <button
                        key={value}
                        type="button"
                        role="tab"
                        aria-selected={tab === value}
                        className={`${styles.tab} ${tab === value ? styles.tabActive : ''}`}
                        onClick={() => setParams(value === 'overview' ? {} : { tab: value }, { replace: true })}
                    >
                        {label}
                    </button>
                ))}
            </div>

            {tab === 'overview' ? (
                <div className={styles.sections}>
                    <section className={styles.section}>
                        <h2 className={styles.sectionTitle}>About</h2>
                        {about.length === 0 ? (
                            <p className={styles.emptyNote}>No description yet. Add one in chat.</p>
                        ) : (
                            <dl className={styles.about}>
                                {about.map((f) => (
                                    <div key={f.key}>
                                        <dt>{f.label}</dt>
                                        <dd>{goal[f.key]}</dd>
                                    </div>
                                ))}
                            </dl>
                        )}
                    </section>

                    <section className={styles.section}>
                        <h2 className={styles.sectionTitle}>Milestones</h2>
                        <MilestoneTimeline milestones={data.milestones} />
                    </section>

                    <section className={styles.section}>
                        <h2 className={styles.sectionTitle}>Todos</h2>
                        <TodoList
                            openTodos={data.openTodos}
                            doneTodos={data.doneTodos}
                            milestones={data.milestones}
                            editable={editable}
                        />
                    </section>

                    <section className={styles.section}>
                        <h2 className={styles.sectionTitle}>Blockers</h2>
                        <BlockerList blockers={data.openBlockers} />
                    </section>
                </div>
            ) : tab === 'notes' ? (
                <section className={styles.section}>
                    <NotesPanel
                        notes={data.notes}
                        recentProgress={data.recentProgress}
                        progressSummary={goal.progressSummary}
                        sessionTitles={data.sessionTitles}
                    />
                </section>
            ) : tab === 'activity' ? (
                <section className={styles.section}>
                    <ActivityTimeline goalId={goal.id} names={names} />
                </section>
            ) : (
                <MemoryTab goalId={goal.id} names={names} />
            )}
        </section>
    )
}

export default GoalDetailPage
