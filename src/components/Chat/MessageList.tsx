import { Link } from 'react-router-dom'
import { USER_MEMORY_TOOLS } from '../../api/userMemory'
import type { LiveReply } from '../../hooks/useConversationStream'
import type { ConversationMessage, Proposal } from '../../types/api'
import { stopNote } from '../../utils/chatText'
import { formatMessageTime } from '../../utils/dates'
import AssistantMessage, { type ReplyTurn } from './AssistantMessage'
import MemoryMarker from './MemoryMarker'
import ProposalCard from './ProposalCard'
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
                .map((c) => ({ name: c.name, display: c.display, ok: c.ok, goalId: c.goalId, durationMs: c.durationMs })),
        }))
}

function unique(ids: (string | null)[]): string[] {
    return [...new Set(ids.filter((id): id is string => id !== null))]
}

interface FooterProps {
    message: ConversationMessage
    proposals: Map<string, Proposal>
    goalTitles: Record<string, string>
    onOther?: () => void
}

/** The goals a reply changed, and the proposals it made (not the ones it only resolved). */
function ReplyFooter({ message, proposals, goalTitles, onOther }: FooterProps) {
    const written = unique(message.toolCalls.filter((c) => c.memoryWrite).map((c) => c.goalId))
    const aboutYou = message.toolCalls.some((c) => c.memoryWrite && USER_MEMORY_TOOLS.has(c.name))
    const made = unique(message.toolCalls.filter((c) => c.name !== 'resolve_proposal').map((c) => c.proposalId))
        .map((id) => proposals.get(id))
        .filter((p): p is Proposal => p !== undefined)
    const loaded = message.loadedGoals
    if (written.length === 0 && !aboutYou && made.length === 0 && loaded.length === 0) return null

    return (
        <>
            {loaded.length > 0 && (
                <p className={styles.loadedGoals}>
                    Dossiers in context:{' '}
                    {loaded.map((g, i) => (
                        <span key={g.goalId}>
                            {i > 0 && ', '}
                            <Link to={`/goals/${g.goalId}`} className={styles.loadedGoalLink}>
                                {g.title}
                            </Link>{' '}
                            (v{g.version}
                            {g.how === 'read' ? ', read in this reply' : ''})
                        </span>
                    ))}
                </p>
            )}
            {(written.length > 0 || aboutYou) && (
                <MemoryMarker
                    goals={written.map((id) => ({ id, title: goalTitles[id] ?? 'Goal' }))}
                    aboutYou={aboutYou}
                />
            )}
            {made.map((proposal) => (
                <ProposalCard
                    key={proposal.id}
                    proposal={proposal}
                    goalTitle={goalTitles[proposal.goalId] ?? null}
                    {...(onOther ? { onOther } : {})}
                />
            ))}
        </>
    )
}

function liveTurns(live: LiveReply): ReplyTurn[] {
    return live.turns.map((t) => ({
        turn: t.turn,
        text: t.text,
        runningTool: t.runningTool,
        toolCalls: t.toolCalls.map((c) => ({
            name: c.name,
            display: c.display,
            ok: c.ok,
            goalId: c.goal?.goalId ?? null,
            durationMs: c.durationMs,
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
    proposals: Proposal[]
    goalTitles: Record<string, string>
    /** Answer a proposal in your own words: focuses the composer. */
    onOther?: () => void
}

const MessageList = ({ messages, pendingUserText, live, proposals, goalTitles, onOther }: MessageListProps) => {
    const turns = live ? liveTurns(live) : []
    const proposalsById = new Map(proposals.map((p) => [p.id, p]))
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
                        footer={
                            <ReplyFooter
                                message={message}
                                proposals={proposalsById}
                                goalTitles={goalTitles}
                                {...(onOther ? { onOther } : {})}
                            />
                        }
                    />
                ),
            )}
            {pendingUserText && <div className={styles.user}>{pendingUserText}</div>}
            {live && <AssistantMessage turns={turns} note={liveNote(live)} thinking={thinking} />}
        </div>
    )
}

export default MessageList
