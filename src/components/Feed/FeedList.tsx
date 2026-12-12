import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { dismissCard, feedKeys, getFeed } from '../../api/feed'
import type { DismissReason, FeedResponse } from '../../types/api'
import { getApiErrorMessage } from '../../utils/apiErrorMessage'
import FeedCard from './FeedCard'
import styles from './Feed.module.scss'

/** The home feed: the cards to show now; a dismissed card leaves the list at once. */
const FeedList = () => {
    const queryClient = useQueryClient()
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

    if (isPending) return null
    if (isError) return <div className={styles.empty}>Could not load suggestions.</div>
    if (data.cards.length === 0) return <div className={styles.empty}>Nothing needs you right now.</div>

    return (
        <div className={styles.list}>
            {data.cards.map((card) => (
                <FeedCard
                    key={card.id}
                    card={card}
                    onDismiss={(cardId, reason, note) => dismiss.mutate({ cardId, reason, note })}
                />
            ))}
        </div>
    )
}

export default FeedList
