import type { GoalStatus } from '../../types/api'
import { STATUS_LABELS } from '../../utils/goalStatusText'
import styles from './Goals.module.scss'

const TONE: Record<GoalStatus, string> = {
    in_progress: styles.toneGood!,
    stalled: styles.toneWarn!,
    off_track: styles.toneBad!,
    achieved: styles.toneDone!,
    archived: styles.toneMuted!,
}

const StatusBadge = ({ status }: { status: GoalStatus }) => (
    <span className={`${styles.badge} ${TONE[status]}`}>{STATUS_LABELS[status]}</span>
)

export default StatusBadge
