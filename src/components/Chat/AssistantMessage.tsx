import type { ReactNode } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { formatMessageTime } from '../../utils/dates'
import { RunningToolChip, ToolCallChip, type ChipCall } from './ToolCallChip'
import styles from './Chat.module.scss'

export interface ReplyTurn {
    turn: number
    text: string
    toolCalls: ChipCall[]
    runningTool?: string | null
}

interface AssistantMessageProps {
    turns: ReplyTurn[]
    note?: string | null
    /** Still replying and nothing to show yet. */
    thinking?: boolean
    /** When the reply was saved; absent while it streams. */
    time?: string
    /** Shown under the reply: memory marker and confirmation cards. */
    footer?: ReactNode
}

/** One assistant reply: each turn's narration, followed by the tool calls of that turn. */
const AssistantMessage = ({ turns, note, thinking, time, footer }: AssistantMessageProps) => (
    <div className={styles.assistant}>
        {turns.map((turn) => (
            <div key={turn.turn} className={styles.turn}>
                {turn.text && (
                    <div className={styles.markdown}>
                        <ReactMarkdown remarkPlugins={[remarkGfm]}>{turn.text}</ReactMarkdown>
                    </div>
                )}
                {(turn.toolCalls.length > 0 || turn.runningTool) && (
                    <div className={styles.chips}>
                        {turn.toolCalls.map((call, i) => (
                            <ToolCallChip key={i} call={call} />
                        ))}
                        {turn.runningTool && <RunningToolChip name={turn.runningTool} />}
                    </div>
                )}
            </div>
        ))}
        {thinking && <div className={styles.thinking} aria-label="Thinking"><span /><span /><span /></div>}
        {note && <p className={styles.note}>{note}</p>}
        {footer}
        {time && (
            <time className={styles.time} dateTime={time}>
                {formatMessageTime(time)}
            </time>
        )}
    </div>
)

export default AssistantMessage
