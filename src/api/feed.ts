import api from './axios'
import type { DismissReason, DismissResult, FeedResponse } from '../types/api'

export const feedKeys = {
    all: ['feed'] as const,
}

export async function getFeed(): Promise<FeedResponse> {
    const { data } = await api.get<FeedResponse>('/feed')
    return data
}

export async function dismissCard(
    cardId: string,
    input: { reason?: DismissReason; note?: string },
): Promise<DismissResult> {
    const { data } = await api.post<DismissResult>(`/feed/${cardId}/dismiss`, input)
    return data
}
