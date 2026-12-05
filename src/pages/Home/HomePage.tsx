import { useQuery, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { conversationKeys, sendMessage } from '../../api/conversations'
import { getGoal, goalKeys } from '../../api/goals'
import Composer from '../../components/Chat/Composer'
import { getApiErrorMessage } from '../../utils/apiErrorMessage'
import type { ChatLocationState } from '../Chat/ChatPage'
import styles from './HomePage.module.scss'

/** Search parameter that preloads a goal into the new conversation, e.g. /home?goal=<id>. */
export const PRELOAD_PARAM = 'goal'

const HomePage = () => {
    const navigate = useNavigate()
    const queryClient = useQueryClient()
    const [params, setParams] = useSearchParams()
    const preloadId = params.get(PRELOAD_PARAM)

    const { data: preloadGoal } = useQuery({
        queryKey: goalKeys.detail(preloadId ?? ''),
        queryFn: () => getGoal(preloadId!),
        enabled: preloadId !== null,
    })

    const clearPreload = () => {
        const next = new URLSearchParams(params)
        next.delete(PRELOAD_PARAM)
        setParams(next, { replace: true })
    }

    const handleSend = async (text: string, faults: string[]) => {
        try {
            const res = await sendMessage({
                text,
                ...(preloadId ? { preloadGoalIds: [preloadId] } : {}),
                ...(faults.length > 0 ? { faults } : {}),
            })
            void queryClient.invalidateQueries({ queryKey: conversationKeys.all })
            const state: ChatLocationState = { runId: res.runId, text }
            navigate(`/c/${res.sessionId}`, { state })
            return true
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Could not start the conversation.', 'error'))
            return false
        }
    }

    return (
        <div className={styles.page}>
            <section className={styles.start}>
                <h1 className={styles.title}>What do you want to move forward today?</h1>
                {preloadId && (
                    <div className={styles.preload}>
                        <span>
                            Chatting about: <strong>{preloadGoal?.goal.title ?? '…'}</strong>
                        </span>
                        <button type="button" className={styles.preloadRemove} aria-label="Remove goal" onClick={clearPreload}>
                            ×
                        </button>
                    </div>
                )}
                <Composer
                    onSend={handleSend}
                    placeholder="Start a goal, report progress, or ask about your plans…"
                    autoFocus
                />
            </section>

            <section className={styles.feed} aria-label="Feed">
                <h2 className={styles.feedTitle}>For you</h2>
                <div className={styles.feedPlaceholder}>
                    Your agent will surface suggestions here — stalled goals, upcoming reviews, things it can do for
                    you.
                </div>
            </section>
        </div>
    )
}

export default HomePage
