import {renderFeatureRecipe, renderRecipeTile} from '../components/recipe-card.js';
import {renderStatus} from '../utils/dom.js';
import {counted} from '../utils/format.js';

export function visibleFeedRecipes(state) {
  return (state.feed?.results || []).filter(({id}) => !state.guestHidden.has(id));
}

export function renderFeedView(state) {
  if (state.feedStatus === 'loading' || state.feedStatus === 'idle') {
    return renderStatus({kind: 'loading', title: 'Загружаем ленту'});
  }
  if (state.feedStatus === 'error') {
    return renderStatus({kind: 'error', title: 'Лента не загрузилась', action: 'retry-feed'});
  }
  const recipes = visibleFeedRecipes(state);
  if (!recipes.length) {
    return renderStatus({
      title: 'В ленте пока пусто',
      text: state.session.authenticated
        ? 'Другие блюда можно найти в каталоге.'
        : 'Скрытые рецепты вернутся после перезагрузки.',
      action: 'open-recipes',
      actionLabel: 'Открыть все рецепты',
    });
  }
  const [recipe, ...upNext] = recipes;
  const total = state.feed.count ?? state.feed.results.length;
  const remaining = Math.max(recipes.length, total - (state.session.authenticated ? 0 : state.guestHidden.size));
  return `<div class="feed-layout">
      <p class="feed-remaining" role="status">В ленте: ${counted(remaining, 'рецепт', 'рецепта', 'рецептов')}</p>
      ${renderFeatureRecipe(recipe, {
        isFavorite: state.favoriteIds.has(recipe.id),
        busy: Boolean(state.busy),
      })}
      ${upNext.length ? `<section class="feed-next" aria-labelledby="feed-next-title">
        <div class="section-heading"><h2 id="feed-next-title">Дальше в ленте</h2><button class="text-button" data-action="open-recipes">Все рецепты</button></div>
        <div class="recipe-grid">${upNext.slice(0, 3).map((nextRecipe) => renderRecipeTile(nextRecipe, {
            isFavorite: state.favoriteIds.has(nextRecipe.id),
          busy: Boolean(state.busy),
        })).join('')}</div>
      </section>` : ''}
    </div>`;
}
