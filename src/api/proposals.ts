import api from './axios'
import type { ProposalResolution } from '../types/api'

export async function confirmProposal(proposalId: string): Promise<ProposalResolution> {
    const { data } = await api.post<ProposalResolution>(`/proposals/${proposalId}/confirm`)
    return data
}

export async function rejectProposal(proposalId: string): Promise<ProposalResolution> {
    const { data } = await api.post<ProposalResolution>(`/proposals/${proposalId}/reject`)
    return data
}
