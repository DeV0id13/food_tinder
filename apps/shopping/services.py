from collections import defaultdict
from dataclasses import replace
from hashlib import sha256
from typing import Literal

from django.db.models import prefetch_related_objects
from rest_framework import status
from rest_framework.exceptions import APIException, NotFound

from apps.accounts.models import User
from apps.planning.models import MealPlan
from apps.planning.selectors import get_locked_plan_for_user

from .calculation import PlannedLine, ShoppingItem, aggregate_shopping_items
from .models import PurchasedIngredient

ShoppingScope = int | Literal["all"]
Contribution = tuple[int, ShoppingItem]


def collect_plan_lines(plan: MealPlan) -> list[PlannedLine]:
    prefetch_related_objects([plan], "slots__recipe__ingredient_lines__ingredient")
    return [
        PlannedLine(
            ingredient_id=line.ingredient.id,
            name=line.ingredient.name,
            unit=line.ingredient.unit,
            quantity=line.quantity,
            servings=slot.servings,
            base_servings=slot.recipe.base_servings,
        )
        for slot in plan.slots.all()
        for line in slot.recipe.ingredient_lines.all()
    ]


def get_shopping_list_for_user(
    *, user: User, plan_id: ShoppingScope
) -> tuple[ShoppingScope, list[ShoppingItem], set[int]]:
    """Согласованный снимок покупок и отметок; вызывается внутри транзакции."""
    if plan_id == "all":
        items, purchased, _ = all_shopping_data(user)
        return plan_id, items, purchased
    plan = get_locked_plan_for_user(user=user, plan_id=plan_id)
    items, purchased = checklist(plan)
    return plan.id, items, purchased


class StaleShoppingQuantity(APIException):
    status_code = status.HTTP_409_CONFLICT
    default_detail = "The shopping quantity has changed."


def checklist(plan: MealPlan) -> tuple[list[ShoppingItem], set[int]]:
    items = aggregate_shopping_items(collect_plan_lines(plan))
    marks = dict(plan.purchased_ingredients.values_list("ingredient_id", "quantity_version"))
    return items, {
        item.ingredient_id
        for item in items
        if marks.get(item.ingredient_id) == item.quantity_version
    }


def invalidate_purchases(sender: type[MealPlan], plan: MealPlan, **kwargs: object) -> None:
    if plan.purchased_ingredients.exists():
        _, valid = checklist(plan)
        plan.purchased_ingredients.exclude(ingredient_id__in=valid).delete()


def set_purchased(
    plan: MealPlan, ingredient_id: int, *, purchased: bool, quantity_version: str
) -> None:
    items = aggregate_shopping_items(collect_plan_lines(plan))
    item = next((item for item in items if item.ingredient_id == ingredient_id), None)
    if item is None:
        raise NotFound
    if quantity_version != item.quantity_version:
        raise StaleShoppingQuantity
    marks = PurchasedIngredient.objects.filter(plan=plan, ingredient_id=ingredient_id)
    if purchased:
        marks.update_or_create(
            plan=plan, ingredient_id=ingredient_id, defaults={"quantity_version": quantity_version}
        )
    else:
        marks.delete()


def all_shopping_data(
    user: User, *, lock: bool = True
) -> tuple[list[ShoppingItem], set[int], dict[int, list[Contribution]]]:
    """Aggregate raw lines across the owner's saved plans, rounding only the final total."""
    plans_query = MealPlan.objects.filter(user=user).order_by("pk")
    if lock:
        plans_query = plans_query.select_for_update()
    plans = list(
        plans_query.prefetch_related(
            "slots__recipe__ingredient_lines__ingredient", "purchased_ingredients"
        )
    )
    lines: list[PlannedLine] = []
    contributions: dict[int, list[Contribution]] = defaultdict(list)
    incomplete: set[int] = set()
    for plan in plans:
        plan_lines = collect_plan_lines(plan)
        lines.extend(plan_lines)
        marks = {
            mark.ingredient_id: mark.quantity_version for mark in plan.purchased_ingredients.all()
        }
        for item in aggregate_shopping_items(plan_lines):
            contributions[item.ingredient_id].append((plan.id, item))
            if marks.get(item.ingredient_id) != item.quantity_version:
                incomplete.add(item.ingredient_id)

    items = [
        replace(
            item,
            quantity_version=sha256(
                "|".join(
                    f"{plan_id}:{part.quantity_version}"
                    for plan_id, part in contributions[item.ingredient_id]
                ).encode()
            ).hexdigest(),
        )
        for item in aggregate_shopping_items(lines)
    ]
    return items, set(contributions) - incomplete, contributions


def set_all_purchased(
    user: User, ingredient_id: int, *, purchased: bool, quantity_version: str
) -> None:
    items, _, contributions = all_shopping_data(user)
    item = next((item for item in items if item.ingredient_id == ingredient_id), None)
    if item is None:
        raise NotFound
    if item.quantity_version != quantity_version:
        raise StaleShoppingQuantity
    for plan_id, part in contributions[ingredient_id]:
        if purchased:
            PurchasedIngredient.objects.update_or_create(
                plan_id=plan_id,
                ingredient_id=ingredient_id,
                defaults={"quantity_version": part.quantity_version},
            )
        else:
            PurchasedIngredient.objects.filter(
                plan_id=plan_id, ingredient_id=ingredient_id
            ).delete()


def clear_all_purchases(user: User) -> None:
    plan_ids = list(
        MealPlan.objects.filter(user=user)
        .order_by("pk")
        .select_for_update()
        .values_list("pk", flat=True)
    )
    PurchasedIngredient.objects.filter(plan_id__in=plan_ids).delete()
