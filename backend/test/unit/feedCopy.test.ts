import { describe, expect, it } from 'vitest'
import { keepsNumbers, templateCopy } from '../../services/feedCopy.js'

describe('keepsNumbers', () => {
    it('needs every non-zero number as a whole number', () => {
        expect(keepsNumbers('已经 9 天没有进展', { idleDays: 9, goalTitle: 'JLPT' })).toBe(true)
        expect(keepsNumbers('19 days', { idleDays: 9 })).toBe(false)
        expect(keepsNumbers('nine days', { idleDays: 9 })).toBe(false)
        expect(keepsNumbers('due today', { daysLeft: 0 })).toBe(true)
    })
})

describe('templateCopy', () => {
    it('keeps its own numbers', () => {
        const facts = { goalTitle: 'JLPT', milestoneTitle: 'Grammar', dueDate: '2026-12-15', daysLeft: 2, openTodos: 3 }
        const copy = templateCopy('milestone_due_soon', facts)
        expect(keepsNumbers(`${copy.title} ${copy.body}`, facts)).toBe(true)
        expect(templateCopy('milestone_due_soon', { ...facts, daysLeft: 0 }).body).toContain('due today')
    })
})
