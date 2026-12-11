import json
import os
from pathlib import Path
from typing import Any

from django.core.files import File
from django.core.management.base import BaseCommand, CommandError
from django.db import transaction

from apps.catalog.models import Ingredient, Recipe, RecipeIngredient

MANIFEST = Path(__file__).with_name("demo_catalog.json")
PHOTO_DIR = Path(__file__).with_name("demo_photos")
NUTRITION_FIELDS = (
    "kcal_per_serving",
    "protein_g_per_serving",
    "fat_g_per_serving",
    "carbs_g_per_serving",
)


def demo_ingredient(key: str, slug: str, name: str, unit: str) -> Ingredient:
    ingredient = Ingredient.objects.filter(slug=slug).first()
    if ingredient is None:
        legacy = Ingredient.objects.filter(slug=f"demo-{key}", name=name, unit=unit).first()
        if legacy is not None:
            # Keep the original ingredient ID and its quantity versions where possible.
            legacy.slug = slug
            legacy.save(update_fields=["slug"])
            return legacy
        return Ingredient.objects.create(slug=slug, name=name, unit=unit)
    if ingredient.unit != unit:
        raise CommandError(f"Demo ingredient {slug} has a different unit.")
    return ingredient


class Command(BaseCommand):
    help = "Add the sample recipes to an explicitly enabled demo database."

    @transaction.atomic
    def handle(self, *args: Any, **options: Any) -> None:
        if os.environ.get("FOODTINDER_DEMO") != "1":
            raise CommandError("Use make demo to seed the isolated demo database.")

        catalog = json.loads(MANIFEST.read_text(encoding="utf-8"))
        ingredients = {
            key: demo_ingredient(key, catalog["ingredient_slugs"].get(key, key), name, unit)
            for key, name, unit in catalog["ingredients"]
        }

        created_count = 0
        for slug, title, meals, minutes, lines, steps in catalog["recipes"]:
            recipe, created = Recipe.objects.get_or_create(
                slug=f"demo-{slug}",
                defaults={
                    "title": title,
                    "description": steps[0],
                    "meal_types": meals,
                    "cooking_time_minutes": minutes,
                    "base_servings": 2,
                    "difficulty": 1 if minutes <= 20 else 2,
                    "steps": steps,
                    "is_active": True,
                    **dict(zip(NUTRITION_FIELDS, catalog["nutrition"].get(slug, ()), strict=False)),
                },
            )
            if created:
                for key, quantity in lines:
                    RecipeIngredient.objects.create(
                        recipe=recipe, ingredient=ingredients[key], quantity=quantity
                    )
                created_count += 1
            if recipe.title == title and not recipe.photo and slug in catalog["photos"]:
                path = PHOTO_DIR / catalog["photos"][slug]["file"]
                with path.open("rb") as photo:
                    recipe.photo.save(path.name, File(photo), save=True)
            if not created:
                # Old demo volumes may already contain both IDs. Change only demo
                # lines with their original quantity and unit. Marks for the old
                # ID are never copied over a different combined quantity.
                for key, quantity in lines:
                    ingredient = ingredients[key]
                    if recipe.ingredient_lines.filter(ingredient=ingredient).exists():
                        continue
                    recipe.ingredient_lines.filter(
                        ingredient__slug=f"demo-{key}",
                        ingredient__unit=ingredient.unit,
                        quantity=quantity,
                    ).update(ingredient=ingredient)

        self.stdout.write(f"Created {created_count} demo recipes.")
