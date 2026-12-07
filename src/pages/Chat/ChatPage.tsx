import { useQuery } from '@tanstack/react-query'
import axios from 'axios'
import { useLayoutEffect, useRef, useState } from 'react'
import toast from 'react-hot-toast'
import { Link, useLocation, useParams } from 'react-router-dom'
import { cancelRun, conversationKeys, getConversation, sendMessage } from '../../api/conversations'
import Composer from '../../components/Chat/Composer'
import MessageList from '../../components/Chat/MessageList'
import { useConversationStream } from '../../hooks/useConversationStream'
import { getApiErrorMessage } from '../../utils/apiErrorMessage'
import styles from './ChatPage.module.scss'

/** Passed by the home page when it starts a conversation. */
export interface ChatLocationState {
    runId?: string
    text?: string
}

/** Pixels from the bottom that still count as "at the bottom". */
const STICK_THRESHOLD = 80

const ChatPage = () => {
    const { sessionId } = useParams()
    // Keyed so moving to another conversation starts from fresh state.
    return sessionId ? <Conversation key={sessionId} sessionId={sessionId} /> : null
}

const Conversation = ({ sessionId }: { sessionId: string }) => {
    const initial = (useLocation().state ?? {}) as ChatLocationState
    const [runId, setRunId] = useState<string | null>(initial.runId ?? null)
    // The user's message until the server has saved it; runId is null while sending.
    const [pending, setPending] = useState<{ text: string; runId: string | null } | null>(
        initial.text ? { text: initial.text, runId: initial.runId ?? null } : null,
    )

    const { data, isPending, isError, error } = useQuery({
        queryKey: conversationKeys.detail(sessionId),
        queryFn: () => getConversation(sessionId),
    })

    // After a reload, follow a run that is still answering.
    const followRunId = runId ?? data?.session.activeRunId ?? null
    const live = useConversationStream(sessionId, followRunId)

    const messages = data?.messages ?? []
    const isSaved = (role: 'user' | 'assistant', id: string | null) =>
        id !== null && messages.some((m) => m.role === role && m.runId === id)

    const pendingText = pending && !isSaved('user', pending.runId) ? pending.text : null
    const replySaved = isSaved('assistant', followRunId)
    const showLive = live.status !== 'idle' && !replySaved
    const streaming = live.status === 'streaming' && !replySaved

    // Keep the view pinned to the bottom while the user is there.
    const scrollRef = useRef<HTMLDivElement>(null)
    const stickToBottom = useRef(true)
    useLayoutEffect(() => {
        const el = scrollRef.current
        if (el && stickToBottom.current) el.scrollTop = el.scrollHeight
    }, [messages.length, pendingText, live])

    const handleScroll = () => {
        const el = scrollRef.current
        if (el) stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < STICK_THRESHOLD
    }

    const handleSend = async (text: string, faults: string[]) => {
        stickToBottom.current = true
        setPending({ text, runId: null })
        try {
            const res = await sendMessage({ sessionId, text, ...(faults.length > 0 ? { faults } : {}) })
            setPending({ text, runId: res.runId })
            setRunId(res.runId)
            return true
        } catch (err) {
            setPending(null)
            toast.error(getApiErrorMessage(err, 'Could not send the message.', 'error'))
            return false
        }
    }

    const composerRef = useRef<HTMLTextAreaElement>(null)
    const handleOther = () => composerRef.current?.focus()

    const handleStop = () => {
        if (followRunId) cancelRun(followRunId).catch(() => toast.error('Could not stop the reply.'))
    }

    if (isError) {
        const notFound = axios.isAxiosError(error) && error.response?.status === 404
        return (
            <div className={styles.empty}>
                <p>{notFound ? 'This conversation no longer exists.' : 'Couldn’t load this conversation.'}</p>
                <Link to="/home">Start a new conversation</Link>
            </div>
        )
    }

    return (
        <div className={styles.page}>
            <header className={styles.header}>
                <h1 className={styles.title}>{data?.session.title ?? (isPending ? '' : 'New conversation')}</h1>
            </header>
            <div className={styles.scroll} ref={scrollRef} onScroll={handleScroll}>
                <div className={styles.column}>
                    {isPending ? (
                        <p className={styles.loading}>Loading…</p>
                    ) : (
                        <MessageList
                            messages={messages}
                            pendingUserText={pendingText}
                            live={showLive ? live : null}
                            proposals={data?.proposals ?? []}
                            goalTitles={data?.goalTitles ?? {}}
                            onOther={handleOther}
                        />
                    )}
                </div>
            </div>
            <div className={styles.composerArea}>
                <div className={styles.column}>
                    <Composer
                        onSend={handleSend}
                        streaming={streaming}
                        onStop={handleStop}
                        placeholder="Reply…"
                        inputRef={composerRef}
                    />
                </div>
            </div>
        </div>
    )
}

export default ChatPage
