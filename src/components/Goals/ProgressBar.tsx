import type { MilestoneProgress } from '../../types/api'
import styles from './Goals.module.scss'

/** Progress counts milestones only. */
const ProgressBar = ({ progress }: { progress: MilestoneProgress }) => {
    const ratio = progress.total === 0 ? 0 : progress.done / progress.total
    return (
        <div className={styles.progress}>
            <div
                className={styles.progressTrack}
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={progress.total}
                aria-valuenow={progress.done}
            >
                <div className={styles.progressFill} style={{ width: `${ratio * 100}%` }} />
            </div>
            <span className={styles.progressText}>
                {progress.total === 0 ? 'No milestones' : `${progress.done}/${progress.total} milestones`}
            </span>
        </div>
    )
}

export default ProgressBar
