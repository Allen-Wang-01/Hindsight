// The Skills section of the goal chat context: the catalog, the core skill and the skills loaded in this conversation.
import { coreSkill, getSkill, isLoadableSkill, loadableSkills, type Skill } from '../skills/loader.js'

export interface SkillsContext {
    text: string
    /** Skills in the section, core first. */
    skills: { name: string; version: string; via: 'core' | 'session' }[]
}

/** Loaded skill names that still exist, deduplicated, in the given order. */
export function knownLoadedSkills(names: readonly string[]): string[] {
    return [...new Set(names)].filter(isLoadableSkill)
}

function block(skill: Skill, note: string): string {
    return `===== skill: ${skill.name} (${note}) =====\n${skill.body}`
}

export function renderSkills(loadedNames: readonly string[]): SkillsContext {
    const core = coreSkill()
    const loaded = knownLoadedSkills(loadedNames).map((name) => getSkill(name)!)
    const loadedSet = new Set(loaded.map((s) => s.name))

    const catalog = loadableSkills().map(
        (s) => `- ${s.name}${loadedSet.has(s.name) ? ' (loaded)' : ''}: ${s.description}`,
    )
    const text = [
        ['Skills you can load with load_skill:', ...catalog].join('\n'),
        block(core, 'always loaded'),
        ...loaded.map((s) => block(s, 'loaded in this conversation')),
    ].join('\n\n')

    return {
        text,
        skills: [
            { name: core.name, version: core.version, via: 'core' },
            ...loaded.map((s) => ({ name: s.name, version: s.version, via: 'session' as const })),
        ],
    }
}
