import type { Profile, ProfileId, Recipe, RecipeList, UserData } from '../../shared/recipe'
import { categoriesFile, parseCategories } from './categories'
import { activeProfiles, isListId, isRecipeId, parseList, parseProfiles, profileFile } from './profiles'
import { isUserData, parseRecipe } from './records'
import type { Snapshot } from './source'

/** The validated records behind one snapshot, limited to the profiles this device may read. */
export interface Catalogue {
  snapshot: Snapshot
  recipes: Recipe[]
  profiles: Profile[] | null
  categories: ReturnType<typeof parseCategories>
  users: ReadonlyMap<ProfileId, Record<string, UserData>>
  lists: ReadonlyMap<ProfileId, RecipeList[]>
  invalid: ReadonlySet<string>
}

const recipeFile = /^recipes\/[^/]+\.json$/

export function withFile(files: Snapshot, path: string, sha: string | undefined): Snapshot {
  const next = { ...files }
  if (sha) next[path] = sha
  else delete next[path]
  return next
}

export async function readCatalogue(snapshot: Snapshot, { deviceId, previous, readJson }: {
  deviceId: ProfileId | null
  previous: Catalogue | null
  readJson: (shas: string[]) => Promise<ReadonlyMap<string, unknown>>
}): Promise<Catalogue> {
  const invalid = new Set<string>()
  const profileSha = snapshot[profileFile]
  const categorySha = snapshot[categoriesFile]
  const files = Object.entries(snapshot)
  const recipeFiles = files.filter(([path]) => recipeFile.test(path))
  const unchanged = previous && recipeFiles.length === previous.recipes.length &&
    recipeFiles.every(([path, sha]) => previous.snapshot[path] === sha && !previous.invalid.has(path))
  const core = await readJson([
    ...[profileSha, categorySha].filter(Boolean),
    ...(unchanged ? [] : recipeFiles.map(([, sha]) => sha)),
  ])
  const profiles = parseProfiles(core.get(profileSha))?.profiles ?? null
  const categories = previous && previous.snapshot[categoriesFile] === categorySha
    ? previous.categories : parseCategories(core.get(categorySha))
  if (profileSha && !profiles) invalid.add(profileFile)
  if (categorySha && !categories) invalid.add(categoriesFile)
  const recipes = unchanged ? previous.recipes : recipeFiles.flatMap(([path, sha]) => {
    const recipe = parseRecipe(core.get(sha), path)
    if (!recipe) invalid.add(path)
    return recipe ?? []
  })

  const active = activeProfiles(profiles ?? [])
  const own = active.find(({ id }) => id === deviceId)
  const allowed = new Map((own?.role === 'admin' ? active : own ? [own] : []).map(({ id }) => [
    'profiles/' + id + '/', id,
  ]))
  const scoped: Snapshot = {}
  const users = new Map<ProfileId, Record<string, UserData>>()
  const lists = new Map<ProfileId, RecipeList[]>()
  const reads = []
  for (const [path, sha] of files) {
    if (path === profileFile || path === categoriesFile || path.startsWith('images/') || recipeFile.test(path)) scoped[path] = sha
    const match = /^(profiles\/[^/]+\/)(user|lists)\/([^/]+)\.json$/.exec(path)
    const profile = match && allowed.get(match[1])
    if (!match || !profile) continue
    const [, , folder, id] = match
    if (folder === 'user' ? !isRecipeId(id) : !isListId(id)) continue
    scoped[path] = sha
    reads.push({ path, sha, profile, folder, id })
  }
  const values = await readJson(reads.map(read => read.sha))
  for (const { path, sha, profile, folder, id } of reads) {
    const value = values.get(sha)
    if (folder === 'user') {
      if (!isUserData(value, id)) { invalid.add(path); continue }
      const data = users.get(profile) ?? {}
      data[id] = value
      users.set(profile, data)
    } else {
      const list = parseList(value)
      if (list?.id !== id) { invalid.add(path); continue }
      const entries = lists.get(profile) ?? []
      entries.push(list)
      lists.set(profile, entries)
    }
  }
  return { snapshot: scoped, profiles, recipes, categories, users, lists, invalid }
}
