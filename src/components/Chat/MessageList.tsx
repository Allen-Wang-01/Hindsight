import type { LiveReply } from '../../hooks/useConversationStream'
import type { ConversationMessage } from '../../types/api'
import { stopNote } from '../../utils/chatText'
import { formatMessageTime } from '../../utils/dates'
import AssistantMessage, { type ReplyTurn } from './AssistantMessage'
import styles from './Chat.module.scss'

/** A saved reply as turns; tool calls are grouped under the turn that made them. */
function savedTurns(message: ConversationMessage): ReplyTurn[] {
    const turns = message.turns ?? []
    const numbers = new Set([...turns.map((t) => t.turn), ...message.toolCalls.map((c) => c.turn)])
    if (numbers.size === 0) return message.content ? [{ turn: 1, text: message.content, toolCalls: [] }] : []
    return [...numbers]
        .sort((a, b) => a - b)
        .map((turn) => ({
            turn,
            text: turns.find((t) => t.turn === turn)?.text ?? '',
            toolCalls: message.toolCalls
                .filter((c) => c.turn === turn)
                .sort((a, b) => a.seq - b.seq)
                .map((c) => ({ name: c.name, arguments: c.arguments, ok: c.ok, errorCode: c.errorCode, goalId: c.goalId })),
        }))
}

function liveTurns(live: LiveReply): ReplyTurn[] {
    return live.turns.map((t) => ({
        turn: t.turn,
        text: t.text,
        runningTool: t.runningTool,
        toolCalls: t.toolCalls.map((c) => ({
            name: c.name,
            arguments: c.arguments,
            ok: c.ok,
            errorCode: c.errorCode ?? null,
            goalId: c.goal?.goalId ?? null,
        })),
    }))
}

function liveNote(live: LiveReply): string | null {
    if (live.status === 'failed') return live.error ?? stopNote('error')
    return stopNote(live.stopReason)
}

interface MessageListProps {
    messages: ConversationMessage[]
    /** The user's message before the server has saved it. */
    pendingUserText: string | null
    /** The reply being streamed, until the saved one arrives. */
    live: LiveReply | null
}

const MessageList = ({ messages, pendingUserText, live }: MessageListProps) => {
    const turns = live ? liveTurns(live) : []
    const thinking = live?.status === 'streaming' && !turns.some((t) => t.text || t.toolCalls.length || t.runningTool)

    return (
        <div className={styles.messages}>
            {messages.map((message) =>
                message.role === 'user' ? (
                    <div key={message.id} className={styles.userMessage}>
                        <div className={styles.user}>{message.content}</div>
                        <time className={styles.time} dateTime={message.occurredAt}>
                            {formatMessageTime(message.occurredAt)}
                        </time>
                    </div>
                ) : (
                    <AssistantMessage
                        key={message.id}
                        turns={savedTurns(message)}
                        note={stopNote(message.stopReason)}
                        time={message.occurredAt}
                    />
                ),
            )}
            {pendingUserText && <div className={styles.user}>{pendingUserText}</div>}
            {live && <AssistantMessage turns={turns} note={liveNote(live)} thinking={thinking} />}
        </div>
    )
}

export default MessageList
