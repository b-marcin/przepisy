// Source of truth for the data repo's files. The extension writes Recipe, and the web app writes profile data.
// Tabs and devices can edit the same path concurrently.

/** Cookidoo recipe id as it appears in the URL, e.g. "r111569". Also the file stem in the data repo. */
export type RecipeId = string & { readonly __brand: "RecipeId" };

/** recipes/<id>.json. Written only by the extension. Re-capturing a recipe overwrites the file. */
export interface Recipe {
  schema: 1;
  id: RecipeId;
  source: {
    site: "cookidoo";
    url: string; // canonical, e.g. https://cookidoo.pl/recipes/recipe/pl/r111569
    capturedAt: string; // ISO 8601
  };
  /** BCP 47 language of the recipe text, from <html lang>, e.g. "pl", "en", "de". Drives the UI's text language hints, not its interface language. */
  lang: string;
  title: string;
  image: RecipeImage | null;
  rating: { value: number; count: string } | null; // count kept as shown ("2.8K")
  times: {
    prepMin: number | null; // "Przygotowanie 20 min" -> 20
    totalMin: number | null; // "Czas całkowity 1 godz. 30 min" -> 90
  };
  servings: { amount: number; unit: string } | null; // "50 sztuk" -> { 50, "sztuk" }
  difficulty: string | null; // as shown, e.g. "łatwy", "easy"
  devices: string[]; // Thermomix versions, e.g. ["TM7", "TM6", "TM5"]
  appliances: string[]; // other recipe-device entries, e.g. ["lodówka", "piekarnik"]
  utensils: string[]; // "Przybory kuchenne" / "Useful items"
  ingredientGroups: IngredientGroup[]; // at least one; title null when the recipe has no sub-headings
  stepGroups: StepGroup[]; // same rule
  tips: string[];
  nutrition: { per: string | null; items: { name: string; value: string }[] } | null;
  tags: string[];
  country: string | null;
}

export interface RecipeImage {
  path: string; // repo-relative, e.g. "images/r111569.avif"
  mime: string; // "image/avif" | "image/jpeg" | "image/webp"
  width: number | null;
  height: number | null;
}

export interface IngredientGroup {
  title: string | null;
  items: Ingredient[];
}

export interface Ingredient {
  text: string; // "150 g miodu", whitespace collapsed
  note: string | null; // recipe-ingredient__description, e.g. "wielokwiatowego"
  /** Cookidoo's 48x48 ingredient picture (img.recipe-ingredient__image src), e.g.
   * "https://assets.tmecosys.com/image/upload/t_web_ingredient_48x48/icons/ingredient_icons/82". Shown from the CDN, not copied
   * into the data repo. Files captured before this field existed lack it: readers treat a missing value as null. */
  icon: string | null;
}

export interface StepGroup {
  title: string | null;
  steps: Step[];
}

/** One numbered step: ordered runs of plain text and Thermomix setting chips. */
export interface Step {
  segments: StepSegment[];
}

export type StepSegment =
  | { kind: "text"; text: string }
  | { kind: "tm"; setting: TmSetting };

/** A <nobr> setting such as "6 min/70°C/obr. 1" or "Ciasto /3 min". */
export interface TmSetting {
  raw: string; // text with icon glyphs removed and whitespace collapsed: "6 min/70°C/obr. 1", "Ciasto /3 min"
  durationSec: number | null; // "6 min" -> 360, "30 sek." -> 30, "1 godz. 5 min" -> 3900, ranges take the upper bound
  temperature: string | null; // "70°C", "Varoma", "120°C"
  speed: string | null; // "1", "5.5", "10", "spoon" for the spoon speed
  reverse: boolean; // counter-clockwise mode
  mode: TmMode | null; // dedicated programme, e.g. dough ("Ciasto")
  glyphs: string[]; // raw private-use icon codes found, e.g. ["e001"], kept so unknown icons are never silently lost
}

export type TmMode = "dough" | "turbo" | "steam" | "other";

/** profiles/<profileId>/user/<id>.json. Absent file means no user data yet. */
export interface UserData {
  schema: 1;
  id: RecipeId;
  favorite: boolean;
  rating: 1 | 2 | 3 | 4 | 5 | null; // the user's own stars, independent of Recipe.rating
  note: string; // free text, may be empty
  cookedOn: string[]; // ISO dates (YYYY-MM-DD), appended when cooking mode reaches the last step and the user confirms
  /** IDs of recorded cooking events, used to recognize retries. Older dates have no IDs. */
  cookingEventIds?: string[];
  updatedAt: string; // ISO 8601
}

/** categories.json at the data repo root. Written only by the extension. Cookidoo recipe pages don't show categories,
 * so the extension asks Cookidoo's Algolia search for each recipe's `categories.id` facet (see shared/categories.ts). */
export interface CategoriesFile {
  schema: 1;
  /** Category ids per recipe. [] means looked up and none found. A recipe missing from the map has not been looked up yet. */
  recipes: Record<string, string[]>;
}

export type ProfileId = string & { readonly __brand: "ProfileId" };
export type ListId = string & { readonly __brand: "ListId" };

/** profiles.json at the data repo root. Written only by the admin's device through ProfileChanges. */
export interface ProfilesFile {
  schema: 1;
  profiles: Profile[];
}

export interface Profile {
  id: ProfileId;
  name: string;
  role: "admin" | "member";
  archived?: true; // hidden from the picker, previews and lists; data files stay untouched
}

/** One admin edit, replayed onto the freshest remote profiles.json at send time. */
export type ProfileChange =
  | { kind: "add"; id: ProfileId; name: string }
  | { kind: "rename"; id: ProfileId; name: string }
  | { kind: "archive"; id: ProfileId; archived: boolean };

/** profiles/<profileId>/lists/<listId>.json */
export interface RecipeList {
  schema: 1;
  id: ListId;
  title: string;
  recipeIds: RecipeId[];
  createdAt: string;
  updatedAt: string;
}
