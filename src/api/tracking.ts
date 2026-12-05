import api from './axios'
import type { WeekOverview } from '../types/api'

export const trackingKeys = {
    all: ['tracking'] as const,
    week: ['tracking', 'week'] as const,
}

export async function getWeekOverview(): Promise<WeekOverview> {
    const { data } = await api.get<WeekOverview>('/tracking/week')
    return data
}
