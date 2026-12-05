import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { getWeekOverview, trackingKeys } from '../../api/tracking'
import ProgressBar from '../../components/Goals/ProgressBar'
import StatusBadge from '../../components/Goals/StatusBadge'
import { TodoRow } from '../../components/Goals/TodoList'
import type { GoalRef, Todo, WeekOverview } from '../../types/api'
import { formatDate, plural } from '../../utils/dates'
import pageStyles from '../../styles/Page.module.scss'
import goalStyles from '../../components/Goals/Goals.module.scss'
import styles from './TrackingPage.module.scss'

/** Todos grouped by goal, in the order their goals first appear. */
function byGoal(rows: WeekOverview['todos']): { goal: GoalRef; todos: Todo[] }[] {
    const groups = new Map<string, { goal: GoalRef; todos: Todo[] }>()
    for (const { goal, todo } of rows) {
        const group = groups.get(goal.id) ?? { goal, todos: [] }
        group.todos.push(todo)
        groups.set(goal.id, group)
    }
    return [...groups.values()]
}

const TodoGroups = ({ rows, today }: { rows: WeekOverview['todos']; today: string }) =>
    byGoal(rows).map(({ goal, todos }) => (
        <div key={goal.id} className={styles.todoGroup}>
            <Link to={`/goals/${goal.id}`} className={styles.groupTitle}>
                {goal.title}
            </Link>
            <ul className={goalStyles.todos}>
                {todos.map((todo) => (
                    <TodoRow key={todo.id} todo={todo} editable today={today} />
                ))}
            </ul>
        </div>
    ))

function dueText(daysUntilDue: number): string {
    if (daysUntilDue < 0) return `${plural(-daysUntilDue, 'day')} overdue`
    if (daysUntilDue === 0) return 'Due today'
    if (daysUntilDue === 1) return 'Due tomorrow'
    return `In ${plural(daysUntilDue, 'day')}`
}

const TrackingPage = () => {
    const { data, isPending, isError } = useQuery({ queryKey: trackingKeys.week, queryFn: getWeekOverview })

    return (
        <section className={`${pageStyles.page} ${pageStyles.wide}`}>
            <h1 className={pageStyles.title}>Tracking</h1>
            {data && (
                <p className={pageStyles.subtitle}>
                    Week of {formatDate(data.weekStart)} – {formatDate(data.weekEnd)}
                </p>
            )}

            {isPending && <p className={goalStyles.emptyNote}>Loading…</p>}
            {isError && <p className={goalStyles.emptyNote}>Couldn’t load this week.</p>}

            {data && data.goals.length === 0 ? (
                <div className={goalStyles.emptyState}>
                    <p>No active goals to track yet.</p>
                    <Link to="/home" className={goalStyles.primaryButton}>
                        Start one in chat
                    </Link>
                </div>
            ) : (
                data && (
                    <div className={styles.layout}>
                        <section className={`${styles.panel} ${styles.main}`}>
                            <h2 className={goalStyles.sectionTitle}>This week</h2>
                            {data.todos.length === 0 ? (
                                <p className={goalStyles.emptyNote}>
                                    {data.undatedTodos.length === 0 ? 'No todos this week.' : 'No todos due this week.'}
                                </p>
                            ) : (
                                <TodoGroups rows={data.todos} today={data.today} />
                            )}
                            {data.undatedTodos.length > 0 && (
                                <details className={styles.undated}>
                                    <summary className={styles.undatedSummary}>
                                        No due date ({data.undatedTodos.length})
                                    </summary>
                                    <TodoGroups rows={data.undatedTodos} today={data.today} />
                                </details>
                            )}
                        </section>

                        <div className={styles.side}>
                            <section className={styles.panel}>
                                <h2 className={goalStyles.sectionTitle}>Coming up</h2>
                                {data.upcomingMilestones.length === 0 ? (
                                    <p className={goalStyles.emptyNote}>No milestones due in the next two weeks.</p>
                                ) : (
                                    <ul className={styles.list}>
                                        {data.upcomingMilestones.map(({ milestone, goal, daysUntilDue }) => (
                                            <li key={milestone.id}>
                                                <Link to={`/goals/${goal.id}`} className={styles.milestone}>
                                                    <span className={styles.milestoneTitle}>{milestone.title}</span>
                                                    <span className={styles.meta}>
                                                        {goal.title} ·{' '}
                                                        <span className={daysUntilDue < 0 ? goalStyles.overdue : undefined}>
                                                            {dueText(daysUntilDue)}
                                                        </span>
                                                    </span>
                                                </Link>
                                            </li>
                                        ))}
                                    </ul>
                                )}
                            </section>

                            <section className={styles.panel}>
                                <h2 className={goalStyles.sectionTitle}>Goals this week</h2>
                                <ul className={styles.list}>
                                    {data.goals.map(({ goal, status, milestoneProgress, progressThisWeek }) => (
                                        <li key={goal.id} className={styles.goalRow}>
                                            <div className={styles.goalTop}>
                                                <Link to={`/goals/${goal.id}`} className={styles.goalTitle}>
                                                    {goal.title}
                                                </Link>
                                                <StatusBadge status={status.status} />
                                            </div>
                                            <ProgressBar progress={milestoneProgress} />
                                            <span className={styles.meta}>
                                                {progressThisWeek === 0
                                                    ? 'No updates this week'
                                                    : `${plural(progressThisWeek, 'update')} this week`}
                                            </span>
                                        </li>
                                    ))}
                                </ul>
                            </section>
                        </div>
                    </div>
                )
            )}
        </section>
    )
}

export default TrackingPage
