import { useId, useState } from 'react'
import { Link } from 'react-router-dom'
import type { ToolDisplay, ToolDisplayHit } from '../../types/api'
import { formatDate } from '../../utils/dates'
import styles from './Chat.module.scss'

export interface ChipCall {
    name: string
    /** The server's summary; null only if it sent none. */
    display: ToolDisplay | null
    ok: boolean
    goalId: string | null
    durationMs: number | null
}

const TONE_CLASS = { old: styles.fieldOld, new: styles.fieldNew }

function labelOf(call: ChipCall): string {
    return call.display?.label ?? call.name
}

function durationText(ms: number): string {
    return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`
}

/** Where a search result came from, as a link to it. */
const HitSource = ({ hit }: { hit: ToolDisplayHit }) => {
    if (hit.kind === 'conversation' && hit.sessionId) {
        return (
            <Link to={`/c/${hit.sessionId}`} className={styles.callLink}>
                {hit.sessionTitle ?? 'Untitled conversation'}
            </Link>
        )
    }
    if (hit.goalId) {
        return (
            <Link to={`/goals/${hit.goalId}?tab=activity`} className={styles.callLink}>
                {hit.goalTitle ?? 'Open goal'}
            </Link>
        )
    }
    return null
}

const SearchHits = ({ hits }: { hits: ToolDisplayHit[] }) => (
    <ol className={styles.callHits}>
        {hits.map((hit, i) => (
            <li key={i} className={styles.callHit}>
                <p className={styles.callHitMeta}>
                    {formatDate(hit.date)} · {hit.kind === 'conversation' ? 'Conversation' : 'Progress'} ·{' '}
                    <span className={hit.relatedness === 'strong' ? styles.hitStrong : undefined}>
                        {hit.relatedness === 'strong' ? 'Strong match' : 'Weak match'}
                    </span>{' '}
                    · <HitSource hit={hit} />
                </p>
                <p className={styles.callHitText}>{hit.summary}</p>
            </li>
        ))}
    </ol>
)

/** The details of one call, shown under the chips when its chip is open. */
const CallDetails = ({ call, id }: { call: ChipCall; id: string }) => {
    const display = call.display
    return (
        <div id={id} className={`${styles.callDetails} ${call.ok ? '' : styles.callDetailsFailed}`}>
            <p className={styles.callTitle}>
                {labelOf(call)}
                {display?.target && <span className={styles.callTarget}> · {display.target}</span>}
            </p>
            {display?.error && <p className={styles.callError}>Failed: {display.error}</p>}
            {display && display.fields.length > 0 && (
                <dl className={styles.callFields}>
                    {display.fields.map((field, i) => (
                        // Labels repeat (several edits, two conversations on one day), so the index is the key.
                        <div key={i}>
                            <dt>{field.label}</dt>
                            <dd className={field.tone ? TONE_CLASS[field.tone] : undefined}>{field.value}</dd>
                        </div>
                    ))}
                </dl>
            )}
            {display?.hits && display.hits.length > 0 && <SearchHits hits={display.hits} />}
            <p className={styles.callMeta}>
                {call.ok ? 'Succeeded' : 'Failed'}
                {call.durationMs !== null && ` · ${durationText(call.durationMs)}`}
                {call.ok && call.goalId && (
                    <>
                        {' · '}
                        <Link to={`/goals/${call.goalId}`} className={styles.callLink}>
                            Open goal
                        </Link>
                    </>
                )}
            </p>
        </div>
    )
}

/** A turn's tool calls as chips; clicking one shows its details below. */
export const ToolCallChips = ({ calls, runningTool }: { calls: ChipCall[]; runningTool?: string | null }) => {
    const [open, setOpen] = useState<number | null>(null)
    const baseId = useId()
    const opened = open !== null ? calls[open] : undefined

    return (
        <>
            <div className={styles.chips}>
                {calls.map((call, i) => (
                    <button
                        key={i}
                        type="button"
                        className={`${styles.chip} ${call.ok ? '' : styles.chipFailed} ${open === i ? styles.chipOpen : ''}`}
                        aria-expanded={open === i}
                        aria-controls={open === i ? `${baseId}-${i}` : undefined}
                        onClick={() => setOpen(open === i ? null : i)}
                    >
                        <span className={styles.chipLabel}>{labelOf(call)}</span>
                        {call.display?.target && <span className={styles.chipDetail}> · {call.display.target}</span>}
                        {!call.ok && <span className={styles.chipError}> · failed</span>}
                    </button>
                ))}
                {runningTool && (
                    <span className={`${styles.chip} ${styles.chipRunning}`}>
                        <span className={styles.chipLabel}>{runningTool}</span>
                        <span className={styles.chipDetail}> …</span>
                    </span>
                )}
            </div>
            {opened && <CallDetails call={opened} id={`${baseId}-${open}`} />}
        </>
    )
}
