import { describe, expect, it } from 'vitest'
import { isMemoryWrite } from '../../agent/toolEffects.js'

describe('isMemoryWrite', () => {
    it('counts applied changes only', () => {
        expect(isMemoryWrite('record_progress', true, { goal_id: 'g1', progress: {} })).toBe(true)
        expect(isMemoryWrite('create_goal', true, { goal_id: 'g1', version: 1, dossier: '...' })).toBe(true)
        expect(isMemoryWrite('update_goal', true, { goal_id: 'g1', goal: {}, pending_confirmation: {} })).toBe(true)
    })

    it('ignores reads, failures, pure proposals and no-ops', () => {
        expect(isMemoryWrite('get_goal_dossier', true, { goal_id: 'g1', dossier: '...' })).toBe(false)
        expect(isMemoryWrite('load_skill', true, { skill: 'learning', version: 'v', content: '...' })).toBe(false)
        expect(isMemoryWrite('record_progress', false, { error: {} })).toBe(false)
        expect(isMemoryWrite('set_goal_lifecycle', true, { goal_id: 'g1', pending_confirmation: {} })).toBe(false)
        expect(isMemoryWrite('update_goal', true, { goal_id: 'g1', note: 'Nothing changed' })).toBe(false)
    })

    it('counts a proposal confirmed in chat only when it was applied', () => {
        expect(isMemoryWrite('resolve_proposal', true, { proposal_id: 'p1', outcome: 'applied' })).toBe(true)
        expect(isMemoryWrite('resolve_proposal', true, { proposal_id: 'p1', outcome: 'stale' })).toBe(false)
        expect(isMemoryWrite('resolve_proposal', true, { proposal_id: 'p1', outcome: 'rejected' })).toBe(false)
    })

    it('counts user memory writes, but not a no-op update', () => {
        expect(isMemoryWrite('remember', true, { memory: {} })).toBe(true)
        expect(isMemoryWrite('update_memory', true, { memory: {}, before: {} })).toBe(true)
        expect(isMemoryWrite('forget', true, { forgotten: {} })).toBe(true)
        expect(isMemoryWrite('update_memory', true, { memory_id: 'm1', note: 'Nothing changed' })).toBe(false)
        expect(isMemoryWrite('remember', false, { error: {} })).toBe(false)
    })
})
