import {MEALS} from '../constants.js';
import {includedSlots, mealsForDay, planProgress} from './plans.js';

/**
 * Fill only missing meal slots by default. The result is a local draft; this
 * function never writes to the API or mutates the caller's plan.
 *
 * Maximize distinct compatible favorites across the entire plan, then reuse
 * recipes only for the remaining slots, preferring different dishes per day.
 * A deterministic rotation allows the user to request a different menu.
 */
export function generatePlanSlots(plan, favorites, {servings = 1, replace = false, rotation = 0} = {}) {
  if (!Number.isInteger(servings) || servings < 1 || servings > 20) {
    throw new RangeError('Количество порций должно быть от 1 до 20.');
  }
  const unique = new Map();
  for (const recipe of favorites || []) {
    if (Number.isInteger(recipe.id) && recipe.id > 0 && typeof recipe.title === 'string'
      && Array.isArray(recipe.meal_types) && !unique.has(recipe.id)) unique.set(recipe.id, recipe);
  }
  const recipes = [...unique.values()].sort((a, b) => a.id - b.id);
  const slots = replace ? [] : includedSlots(plan).map((slot) => ({...slot}));
  const count = new Map();
  const usedDays = new Map();

  for (const slot of slots) {
    count.set(slot.recipe_id, (count.get(slot.recipe_id) || 0) + 1);
    if (!usedDays.has(slot.recipe_id)) usedDays.set(slot.recipe_id, new Set());
    usedDays.get(slot.recipe_id).add(slot.day_index);
  }

  let generated = 0;
  let missing = 0;
  let repeated = 0;

  const pending = [];
  for (let day = 0; day < plan.duration_days; day++) {
    for (const {id: mealType} of MEALS.filter(({id}) => mealsForDay(plan, day).includes(id))) {
      if (slots.some((slot) => slot.day_index === day && slot.meal_type === mealType)) continue;

      const compatible = recipes.filter((recipe) => recipe.meal_types.includes(mealType));
      if (!compatible.length) {
        missing += 1;
        continue;
      }

      const shift = ((rotation % compatible.length) + compatible.length) % compatible.length;
      pending.push({day, mealType, compatible: [...compatible.slice(shift), ...compatible.slice(0, shift)]});
    }
  }

  // Maximum bipartite matching: move an earlier assignment when it frees the
  // only compatible unused recipe for a later slot. Manual selections stay fixed.
  const owners = new Map();
  const distinct = new Map();
  function assign(target, visited) {
    for (const recipe of target.compatible) {
      if (!count.has(recipe.id) && !owners.has(recipe.id) && !visited.has(recipe.id)) {
        owners.set(recipe.id, target);
        distinct.set(target, recipe);
        return true;
      }
    }
    for (const recipe of target.compatible) {
      if (count.has(recipe.id) || visited.has(recipe.id)) continue;
      visited.add(recipe.id);
      const owner = owners.get(recipe.id);
      if (owner && assign(owner, visited)) {
        owners.set(recipe.id, target);
        distinct.set(target, recipe);
        return true;
      }
    }
    return false;
  }
  for (const target of pending) assign(target, new Set());

  function addSlot({day, mealType}, recipe) {
    if (count.has(recipe.id)) repeated += 1;
    slots.push({
      day_index: day,
      meal_type: mealType,
      recipe_id: recipe.id,
      recipe_title: recipe.title,
      recipe_image_url: recipe.image_url || '',
      servings,
    });
    count.set(recipe.id, (count.get(recipe.id) || 0) + 1);
    if (!usedDays.has(recipe.id)) usedDays.set(recipe.id, new Set());
    usedDays.get(recipe.id).add(day);
    generated += 1;
  }

  // Count every distinct assignment before deciding where repeats are necessary.
  for (const [target, recipe] of distinct) addSlot(target, recipe);
  for (const target of pending) {
    if (distinct.has(target)) continue;
    const ranked = target.compatible.map((recipe, index) => {
      const days = usedDays.get(recipe.id);
      const sameDay = days?.has(target.day) ? 1 : 0;
      const adjacent = days && [...days].some((day) => Math.abs(target.day - day) === 1) ? 1 : 0;
      return {recipe, sameDay, usage: count.get(recipe.id) || 0, adjacent, index};
    });
    ranked.sort((a, b) => a.sameDay - b.sameDay || a.usage - b.usage
      || a.adjacent - b.adjacent || a.index - b.index);
    addSlot(target, ranked[0].recipe);
  }

  const mealOrder = new Map(MEALS.map(({id}, index) => [id, index]));
  slots.sort((a, b) => a.day_index - b.day_index
    || mealOrder.get(a.meal_type) - mealOrder.get(b.meal_type));

  return {slots, generated, missing, repeated, total: planProgress(plan).total};
}
