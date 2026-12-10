import { describe, expect, it } from 'vitest'
import { knownLoadedSkills, renderSkills } from '../../agent/context/skills.js'
import { coreSkill, getSkill, loadableSkills, parseSkill, skillForGoalType } from '../../agent/skills/loader.js'

describe('parseSkill', () => {
    it('reads the frontmatter fields and the body', () => {
        const skill = parseSkill('---\nname: demo\ndescription: Load: for demos\ngoal_type: learning\n---\n\nBody text\n', 'demo')
        expect(skill).toMatchObject({ name: 'demo', description: 'Load: for demos', goalType: 'learning', body: 'Body text' })
        expect(skill.version).toMatch(/^[0-9a-f]{12}$/)
    })

    it('rejects a file without frontmatter, without a description, or named differently', () => {
        expect(() => parseSkill('Body only', 'demo')).toThrow(/missing frontmatter/)
        expect(() => parseSkill('---\nname: demo\n---\nBody', 'demo')).toThrow(/required/)
        expect(() => parseSkill('---\nname: other\ndescription: d\n---\nBody', 'demo')).toThrow(/does not match/)
    })

    it('changes the version when the content changes', () => {
        const a = parseSkill('---\nname: demo\ndescription: d\n---\nOne', 'demo')
        const b = parseSkill('---\nname: demo\ndescription: d\n---\nTwo', 'demo')
        expect(a.version).not.toBe(b.version)
    })
})

describe('skill files', () => {
    it('loads core plus the learning and project skills', () => {
        expect(coreSkill().body).toContain('WRITING TO MEMORY')
        expect(loadableSkills().map((s) => s.name)).toEqual(['learning', 'project'])
        expect(skillForGoalType('learning')?.name).toBe('learning')
        expect(skillForGoalType('project')?.name).toBe('project')
        expect(skillForGoalType('habit')).toBeUndefined()
    })
})

describe('renderSkills', () => {
    it('lists the catalog and the core skill when nothing is loaded', () => {
        const { text, skills } = renderSkills([])
        expect(text).toContain('Skills you can load with load_skill:\n- learning: ')
        expect(text).toContain('===== skill: core (always loaded) =====')
        expect(text).not.toContain('===== skill: learning')
        expect(skills).toEqual([{ name: 'core', version: coreSkill().version, via: 'core' }])
    })

    it('adds the loaded skills and marks them in the catalog, ignoring unknown names', () => {
        const { text, skills } = renderSkills(['learning', 'gone', 'learning', 'core'])
        expect(text).toContain('- learning (loaded): ')
        expect(text).toContain(`===== skill: learning (loaded in this conversation) =====\n${getSkill('learning')!.body}`)
        expect(skills.map((s) => [s.name, s.via])).toEqual([
            ['core', 'core'],
            ['learning', 'session'],
        ])
    })

    it('keeps only names that can be loaded', () => {
        expect(knownLoadedSkills(['project', 'core', 'gone', 'project'])).toEqual(['project'])
    })
})
