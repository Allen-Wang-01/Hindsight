import { useMutation, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { conversationKeys } from '../api/conversations'
import { goalKeys } from '../api/goals'
import { confirmProposal, rejectProposal } from '../api/proposals'
import { trackingKeys } from '../api/tracking'
import { feedKeys } from '../api/feed'
import { getApiErrorMessage } from '../utils/apiErrorMessage'

type Action = 'confirm' | 'reject'

/** Confirms or rejects a proposal from its card, then refreshes everything it may have changed. */
export function useProposalAction() {
    const queryClient = useQueryClient()
    return useMutation({
        mutationFn: ({ proposalId, action }: { proposalId: string; action: Action }) =>
            action === 'confirm' ? confirmProposal(proposalId) : rejectProposal(proposalId),
        onSuccess: (result) => {
            if (result.outcome === 'applied') toast.success('Change applied.')
            if (result.outcome === 'stale') toast.error('The goal changed since this was proposed. Nothing was applied.')
        },
        onError: (err) => {
            toast.error(getApiErrorMessage(err, 'Could not update the proposal.', 'error'))
        },
        onSettled: () => {
            void queryClient.invalidateQueries({ queryKey: conversationKeys.all })
            void queryClient.invalidateQueries({ queryKey: goalKeys.all })
            void queryClient.invalidateQueries({ queryKey: trackingKeys.all })
            void queryClient.invalidateQueries({ queryKey: feedKeys.all })
        },
    })
}
