import { Clock3, Heart, Users } from 'lucide-react'
import { memo, type ReactNode } from 'react'
import type { Recipe, UserData } from '../../shared/recipe'
import { minutesLabel } from './food'
import type { LibraryStore } from './library-store'
import { servingsLabel } from './portions'
import { recipeHref } from './router'
import { cn, CookidooRating, RecipePhoto } from './ui'

export const RecipeCard = memo(function RecipeCard({ recipe, store, favorite, rating, actions, onOpen }: {
  recipe: Recipe; store: LibraryStore; favorite?: boolean; rating?: UserData['rating']; actions?: ReactNode; onOpen?: () => void
}) {
  return <li className={cn("min-w-0", actions && "recipe-with-action")}>
    <a className="recipe-card" href={recipeHref(recipe.id)} lang={recipe.lang} onClick={onOpen}>
      <RecipePhoto recipe={recipe} store={store} />
      {favorite && <span className="favorite-marker" aria-label="Ulubiony" lang="pl"><Heart size={16} fill="currentColor" aria-hidden="true" /></span>}
      <div className="card-content">
        <h2 className="recipe-title card-title">{recipe.title}</h2>
        <div className="card-meta tabular-nums">
          {recipe.times.totalMin !== null && <span className="card-time" lang="pl"><Clock3 size={14} aria-hidden="true" />{minutesLabel(recipe.times.totalMin)}</span>}
          {recipe.servings && <span><Users size={14} aria-hidden="true" />{servingsLabel(recipe.servings)}</span>}
          {(recipe.rating || rating) && <div className="card-ratings">
            {recipe.rating && <CookidooRating rating={recipe.rating} />}
            {rating && <span className="your-rating" role="img" aria-label={'Twoja ocena ' + rating + ' z 5'} lang="pl">Twoja {rating}</span>}
          </div>}
        </div>
      </div>
    </a>
    {actions}
  </li>
})
