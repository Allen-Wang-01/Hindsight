import { Link } from 'react-router-dom'
import { toolDetail, toolLabel } from '../../utils/toolLabels'
import styles from './Chat.module.scss'

export interface ChipCall {
    name: string
    arguments: unknown
    ok: boolean
    errorCode: string | null
    goalId: string | null
}

/** One tool call as a compact chip; links to the goal it touched. */
export const ToolCallChip = ({ call }: { call: ChipCall }) => {
    const detail = toolDetail(call.arguments)
    const text = (
        <>
            <span className={styles.chipLabel}>{toolLabel(call.name, call.arguments)}</span>
            {detail && <span className={styles.chipDetail}> · {detail}</span>}
            {!call.ok && <span className={styles.chipError}> · failed{call.errorCode ? ` (${call.errorCode})` : ''}</span>}
        </>
    )
    const className = call.ok ? styles.chip : `${styles.chip} ${styles.chipFailed}`

    if (call.ok && call.goalId) {
        return (
            <Link to={`/goals/${call.goalId}`} className={`${className} ${styles.chipLink}`}>
                {text}
            </Link>
        )
    }
    return <span className={className}>{text}</span>
}

/** Shown while a tool is running. */
export const RunningToolChip = ({ name }: { name: string }) => (
    <span className={`${styles.chip} ${styles.chipRunning}`}>
        <span className={styles.chipLabel}>{toolLabel(name, null)}</span>
        <span className={styles.chipDetail}> …</span>
    </span>
)
