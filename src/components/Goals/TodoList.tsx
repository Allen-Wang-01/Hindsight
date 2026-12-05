import { useTodoToggle } from '../../hooks/useTodoToggle'
import type { Milestone, Todo } from '../../types/api'
import { formatDate } from '../../utils/dates'
import styles from './Goals.module.scss'

interface TodoRowProps {
    todo: Todo
    /** Shown under the title, e.g. the milestone or goal it belongs to. */
    context?: string | null
    editable: boolean
    /** Highlights an open todo past its due date. */
    today?: string
}

/** One checkable todo. Checking it off logs a progress event on the server. */
export const TodoRow = ({ todo, context, editable, today }: TodoRowProps) => {
    const toggle = useTodoToggle()
    const done = todo.status === 'done'
    const overdue = !done && today !== undefined && todo.dueDate !== null && todo.dueDate < today

    return (
        <li className={`${styles.todo} ${done ? styles.todoDone : ''}`}>
            <label className={styles.todoLabel}>
                <input
                    type="checkbox"
                    className={styles.checkbox}
                    checked={done}
                    disabled={!editable}
                    onChange={(e) =>
                        toggle.mutate({ goalId: todo.goalId, todoId: todo.id, status: e.target.checked ? 'done' : 'open' })
                    }
                />
                <span className={styles.todoText}>
                    <span className={styles.todoTitle}>{todo.title}</span>
                    {(context || todo.dueDate) && (
                        <span className={styles.todoMeta}>
                            {context}
                            {context && todo.dueDate && ' · '}
                            {todo.dueDate && (
                                <span className={overdue ? styles.overdue : undefined}>Due {formatDate(todo.dueDate)}</span>
                            )}
                        </span>
                    )}
                </span>
            </label>
        </li>
    )
}

interface TodoListProps {
    openTodos: Todo[]
    doneTodos: Todo[]
    milestones: Milestone[]
    editable: boolean
}

const TodoList = ({ openTodos, doneTodos, milestones, editable }: TodoListProps) => {
    const milestoneTitle = (id: string | null) => milestones.find((m) => m.id === id)?.title ?? null
    const today = new Date().toISOString().slice(0, 10)

    if (openTodos.length === 0 && doneTodos.length === 0) {
        return <p className={styles.emptyNote}>No todos yet. Ask for next steps in chat.</p>
    }

    return (
        <>
            {openTodos.length > 0 ? (
                <ul className={styles.todos}>
                    {openTodos.map((todo) => (
                        <TodoRow
                            key={todo.id}
                            todo={todo}
                            context={milestoneTitle(todo.milestoneId)}
                            editable={editable}
                            today={today}
                        />
                    ))}
                </ul>
            ) : (
                <p className={styles.emptyNote}>All todos are done.</p>
            )}
            {doneTodos.length > 0 && (
                <details className={styles.doneTodos}>
                    <summary>Done ({doneTodos.length})</summary>
                    <ul className={styles.todos}>
                        {doneTodos.map((todo) => (
                            <TodoRow key={todo.id} todo={todo} context={milestoneTitle(todo.milestoneId)} editable={editable} />
                        ))}
                    </ul>
                </details>
            )}
        </>
    )
}

export default TodoList
