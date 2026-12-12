from collections import defaultdict
from dataclasses import replace
from hashlib import sha256
from itertools import groupby
from operator import itemgetter
from typing import Literal

from django.db.models import prefetch_related_objects
from rest_framework import status
from rest_framework.exceptions import APIException, NotFound

from apps.accounts.models import User
from apps.planning.models import MealPlan
from apps.planning.selectors import get_locked_plan_for_user

from .calculation import (
    PlannedLine,
    ShoppingItem,
    ShoppingTotal,
    aggregate_shopping_items,
    shopping_items,
    sum_plan_lines,
)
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


def invalidate_purchases(sender: type[MealPlan], plan: MealPlan, **kwargs: object) -> int:
    if not plan.purchased_ingredients.exists():
        return 0
    _, valid = checklist(plan)
    deleted, _ = plan.purchased_ingredients.exclude(ingredient_id__in=valid).delete()
    return deleted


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
    plan_ids = list(plans_query.values_list("pk", flat=True))
    marks = {
        (plan_id, ingredient_id): version
        for plan_id, ingredient_id, version in PurchasedIngredient.objects.filter(
            plan_id__in=plan_ids
        ).values_list("plan_id", "ingredient_id", "quantity_version")
    }
    # Read only the fields used in the calculation. Lock the same plan rows,
    # in the same order, before taking the ingredient and mark snapshots.
    rows = (
        MealPlan.objects.filter(pk__in=plan_ids, slots__recipe__ingredient_lines__isnull=False)
        .order_by("pk")
        .values_list(
            "pk",
            "slots__recipe__ingredient_lines__ingredient_id",
            "slots__recipe__ingredient_lines__ingredient__name",
            "slots__recipe__ingredient_lines__ingredient__unit",
            "slots__recipe__ingredient_lines__quantity",
            "slots__servings",
            "slots__recipe__base_servings",
        )
    )
    totals: dict[int, ShoppingTotal] = {}
    contributions: dict[int, list[Contribution]] = defaultdict(list)
    incomplete: set[int] = set()
    complete: set[int] = set()
    for plan_id, plan_rows in groupby(rows.iterator(chunk_size=2000), key=itemgetter(0)):
        plan_totals = sum_plan_lines(
            PlannedLine(ingredient_id, name, unit, quantity, servings, base_servings)
            for _, ingredient_id, name, unit, quantity, servings, base_servings in plan_rows
        )
        for ingredient_id, part in plan_totals.items():
            total = totals.get(ingredient_id)
            totals[ingredient_id] = (
                replace(total, amount=total.amount + part.amount) if total is not None else part
            )
        for item in shopping_items(plan_totals):
            contributions[item.ingredient_id].append((plan_id, item))
            if marks.get((plan_id, item.ingredient_id)) != item.quantity_version:
                incomplete.add(item.ingredient_id)
            else:
                complete.add(item.ingredient_id)

    items = [
        replace(
            item,
            partially_purchased=(
                item.ingredient_id in complete and item.ingredient_id in incomplete
            ),
            quantity_version=sha256(
                "|".join(
                    f"{plan_id}:{part.quantity_version}"
                    for plan_id, part in contributions[item.ingredient_id]
                ).encode()
            ).hexdigest(),
        )
        for item in shopping_items(totals)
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
    parts = contributions[ingredient_id]
    if purchased:
        PurchasedIngredient.objects.bulk_create(
            [
                PurchasedIngredient(
                    plan_id=plan_id,
                    ingredient_id=ingredient_id,
                    quantity_version=part.quantity_version,
                )
                for plan_id, part in parts
            ],
            update_conflicts=True,
            update_fields=["quantity_version"],
            unique_fields=["plan", "ingredient"],
        )
    else:
        PurchasedIngredient.objects.filter(
            plan_id__in=[plan_id for plan_id, _ in parts], ingredient_id=ingredient_id
        ).delete()


def clear_all_purchases(user: User) -> None:
    plan_ids = list(
        MealPlan.objects.filter(user=user)
        .order_by("pk")
        .select_for_update()
        .values_list("pk", flat=True)
    )
    PurchasedIngredient.objects.filter(plan_id__in=plan_ids).delete()
