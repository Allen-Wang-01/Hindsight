import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Link } from 'react-router-dom'
import type { GoalNotes, ProgressEvent } from '../../types/api'
import { formatDate, formatDateTime } from '../../utils/dates'
import styles from './Goals.module.scss'

const KIND_LABELS: Record<ProgressEvent['kind'], string> = {
    progress: 'Progress',
    todo_done: 'Todo done',
    milestone_done: 'Milestone done',
}

function Source({ sessionId, titles }: { sessionId: string | null; titles: Record<string, string | null> }) {
    if (!sessionId) return <span className={styles.source}>from panel</span>
    if (!(sessionId in titles)) return <span className={styles.source}>from a deleted conversation</span>
    return (
        <Link to={`/c/${sessionId}`} className={`${styles.source} ${styles.sourceLink}`}>
            {titles[sessionId] ?? 'in conversation'}
        </Link>
    )
}

interface NotesPanelProps {
    notes: GoalNotes
    /** Not yet folded into the summary, newest first. */
    recentProgress: ProgressEvent[]
    progressSummary: string | null
    sessionTitles: Record<string, string | null>
}

/** The goal's notes as the agent keeps them, with the dated timeline right below. */
const NotesPanel = ({ notes, recentProgress, progressSummary, sessionTitles }: NotesPanelProps) => (
    <div className={styles.notesPanel}>
        {notes.version === 0 ? (
            <p className={styles.emptyNote}>Notes appear here as you work on this goal in chat.</p>
        ) : (
            <>
                <div className={styles.notes}>
                    <ReactMarkdown remarkPlugins={[remarkGfm]}>{notes.content}</ReactMarkdown>
                </div>
                {notes.updatedAt && (
                    <p className={styles.notesMeta}>
                        Updated {formatDateTime(notes.updatedAt)} ·{' '}
                        <Source sessionId={notes.sourceSessionId} titles={sessionTitles} />
                    </p>
                )}
            </>
        )}

        <h3 className={styles.subTitle}>Timeline</h3>
        {recentProgress.length === 0 && !progressSummary ? (
            <p className={styles.emptyNote}>No progress yet.</p>
        ) : (
            <ol className={styles.notesTimeline}>
                {recentProgress.map((e) => (
                    <li key={e.id}>
                        <span className={styles.notesTimelineDate}>{formatDate(e.occurredAt)}</span>
                        <span>
                            {e.kind !== 'progress' && <span className={styles.activityKind}>{KIND_LABELS[e.kind]} </span>}
                            {e.summary}
                        </span>
                    </li>
                ))}
                {progressSummary && (
                    <li>
                        <span className={styles.notesTimelineDate}>Earlier</span>
                        <span>{progressSummary}</span>
                    </li>
                )}
            </ol>
        )}
    </div>
)

export default NotesPanel
