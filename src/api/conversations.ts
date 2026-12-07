import api from './axios'
import type {
    ConversationConfig,
    ConversationDetail,
    ConversationSummary,
    SendMessageRequest,
    SendMessageResponse,
} from '../types/api'

export const conversationKeys = {
    all: ['conversations'] as const,
    list: (query: string) => ['conversations', 'list', query] as const,
    detail: (sessionId: string) => ['conversations', 'detail', sessionId] as const,
    config: ['conversations', 'config'] as const,
}

export async function listConversations(query: string): Promise<ConversationSummary[]> {
    const { data } = await api.get<{ sessions: ConversationSummary[] }>('/conversations', {
        params: query ? { q: query } : {},
    })
    return data.sessions
}

export async function getConversation(sessionId: string): Promise<ConversationDetail> {
    const { data } = await api.get<ConversationDetail>(`/conversations/${sessionId}`)
    return data
}

export async function getConversationConfig(): Promise<ConversationConfig> {
    const { data } = await api.get<ConversationConfig>('/conversations/config')
    return data
}

export async function sendMessage(body: SendMessageRequest): Promise<SendMessageResponse> {
    const { data } = await api.post<SendMessageResponse>('/conversations/messages', body)
    return data
}

export async function cancelRun(runId: string): Promise<void> {
    await api.delete(`/conversations/runs/${runId}`)
}

/** EventSource cannot use axios, so the stream URL is built from the same base. */
export function runStreamUrl(runId: string): string {
    return `${import.meta.env.VITE_API_BASE_URL ?? ''}/conversations/runs/${runId}/stream`
}

export async function renameConversation(sessionId: string, title: string): Promise<ConversationSummary> {
    const { data } = await api.patch<{ session: ConversationSummary }>(`/conversations/${sessionId}`, { title })
    return data.session
}

/** Permanent. The server answers 409 while a reply is running. */
export async function deleteConversation(sessionId: string): Promise<void> {
    await api.delete(`/conversations/${sessionId}`)
}
