// Loads the goal chat skills (Markdown files with a frontmatter header) from this folder.
import { readFileSync } from 'node:fs'
import { hashInput } from '../../lib/hash.js'

export interface Skill {
    name: string
    description: string
    /** Goal type the skill is written for, if any. */
    goalType: string | null
    body: string
    /** Content hash of the whole file. */
    version: string
}

/** Always in the context; never loaded with load_skill. */
export const CORE_SKILL = 'core'

const SKILL_FILES = ['core', 'learning', 'project'] as const

/** Splits `---\nkey: value\n---\nbody` into its fields and body. */
export function parseSkill(source: string, fileName: string): Skill {
    const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(source)
    if (!match) throw new Error(`Skill ${fileName}: missing frontmatter`)
    const fields = new Map<string, string>()
    for (const line of match[1]!.split(/\r?\n/)) {
        if (line.trim() === '') continue
        const colon = line.indexOf(':')
        if (colon <= 0) throw new Error(`Skill ${fileName}: bad frontmatter line "${line}"`)
        fields.set(line.slice(0, colon).trim(), line.slice(colon + 1).trim())
    }
    const name = fields.get('name')
    const description = fields.get('description')
    if (!name || !description) throw new Error(`Skill ${fileName}: name and description are required`)
    if (name !== fileName) throw new Error(`Skill ${fileName}: name "${name}" does not match the file name`)
    return {
        name,
        description,
        goalType: fields.get('goal_type') ?? null,
        body: match[2]!.trim(),
        version: hashInput(source).slice(0, 12),
    }
}

function loadSkills(): Map<string, Skill> {
    const skills = new Map<string, Skill>()
    for (const file of SKILL_FILES) {
        const source = readFileSync(new URL(`./${file}.md`, import.meta.url), 'utf8')
        skills.set(file, parseSkill(source, file))
    }
    return skills
}

const SKILLS = loadSkills()

export function getSkill(name: string): Skill | undefined {
    return SKILLS.get(name)
}

export function coreSkill(): Skill {
    return SKILLS.get(CORE_SKILL)!
}

/** Skills the agent can load, in catalog order. */
export function loadableSkills(): Skill[] {
    return [...SKILLS.values()].filter((s) => s.name !== CORE_SKILL)
}

export function isLoadableSkill(name: string): boolean {
    return name !== CORE_SKILL && SKILLS.has(name)
}

/** The loadable skill written for a goal type, if any. */
export function skillForGoalType(goalType: string): Skill | undefined {
    return loadableSkills().find((s) => s.goalType === goalType)
}
