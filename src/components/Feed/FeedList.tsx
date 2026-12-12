import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { useNavigate } from 'react-router-dom'
import { dismissCard, executeCard, feedKeys, getFeed } from '../../api/feed'
import { goalKeys } from '../../api/goals'
import { trackingKeys } from '../../api/tracking'
import type { DismissReason, FeedResponse } from '../../types/api'
import { getApiErrorMessage } from '../../utils/apiErrorMessage'
import FeedCard from './FeedCard'
import styles from './Feed.module.scss'

/** Search parameter of /home that opens a new conversation from a card, e.g. /home?suggestion=<id>. */
export const SUGGESTION_PARAM = 'suggestion'

/** The home feed: the cards to show now; a dismissed card leaves the list at once. */
const FeedList = () => {
    const queryClient = useQueryClient()
    const navigate = useNavigate()
    const { data, isPending, isError } = useQuery({ queryKey: feedKeys.all, queryFn: getFeed })

    const dismiss = useMutation({
        mutationFn: (vars: { cardId: string; reason: DismissReason; note: string }) =>
            dismissCard(vars.cardId, { reason: vars.reason, ...(vars.note.trim() ? { note: vars.note.trim() } : {}) }),
        onMutate: async ({ cardId }) => {
            await queryClient.cancelQueries({ queryKey: feedKeys.all })
            const previous = queryClient.getQueryData<FeedResponse>(feedKeys.all)
            queryClient.setQueryData<FeedResponse>(feedKeys.all, (old) =>
                old ? { cards: old.cards.filter((c) => c.id !== cardId) } : old,
            )
            return { previous }
        },
        onSuccess: (result) => {
            if (result.status === 'snoozed') toast.success('I’ll bring this back in 3 days.')
        },
        onError: (err, _vars, context) => {
            if (context?.previous) queryClient.setQueryData(feedKeys.all, context.previous)
            toast.error(getApiErrorMessage(err, 'Could not dismiss the card.', 'error'))
        },
    })

    const execute = useMutation({
        mutationFn: (cardId: string) => executeCard(cardId),
        onSuccess: (result) => {
            if (result.outcome === 'executed') {
                toast.success('Done.')
                return
            }
            toast(
                (shown) => (
                    <span className={styles.staleToast}>
                        This goal changed since the card was made, so nothing was done.{' '}
                        <a
                            href={`/home?goal=${result.goalId}`}
                            onClick={(e) => {
                                e.preventDefault()
                                toast.dismiss(shown.id)
                                navigate(`/home?goal=${result.goalId}`)
                            }}
                        >
                            Chat about it instead?
                        </a>
                    </span>
                ),
                { duration: 8000 },
            )
        },
        onError: (err) => toast.error(getApiErrorMessage(err, 'Could not run the card.', 'error')),
        onSettled: () => {
            void queryClient.invalidateQueries({ queryKey: feedKeys.all })
            void queryClient.invalidateQueries({ queryKey: goalKeys.all })
            void queryClient.invalidateQueries({ queryKey: trackingKeys.all })
        },
    })

    if (isPending) {
        return (
            <div className={styles.list} aria-busy="true" aria-label="Loading suggestions">
                {[0, 1].map((i) => (
                    <div key={i} className={`${styles.card} ${styles.placeholder}`} aria-hidden="true">
                        <span className={`${styles.bar} ${styles.barShort}`} />
                        <span className={`${styles.bar} ${styles.barTitle}`} />
                        <span className={styles.bar} />
                        <span className={`${styles.bar} ${styles.barLong}`} />
                    </div>
                ))}
            </div>
        )
    }
    if (isError) return <div className={styles.empty}>Could not load suggestions.</div>
    if (data.cards.length === 0) return <div className={styles.empty}>Nothing needs you right now.</div>

    return (
        <div className={styles.list}>
            {data.cards.map((card) => (
                <FeedCard
                    key={card.id}
                    card={card}
                    executing={execute.isPending && execute.variables === card.id}
                    onChat={(cardId) => navigate(`/home?${SUGGESTION_PARAM}=${cardId}`)}
                    onExecute={(cardId) => execute.mutate(cardId)}
                    onDismiss={(cardId, reason, note) => dismiss.mutate({ cardId, reason, note })}
                />
            ))}
        </div>
    )
}

export default FeedList
