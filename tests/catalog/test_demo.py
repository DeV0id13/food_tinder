from io import StringIO

import pytest
from django.core.management import call_command
from django.core.management.base import CommandError

from apps.catalog.models import Ingredient, Recipe, RecipeIngredient


@pytest.mark.django_db
def test_demo_seed_is_explicit_and_preserves_existing_edits(monkeypatch, settings, tmp_path):
    settings.MEDIA_ROOT = tmp_path
    monkeypatch.delenv("FOODTINDER_DEMO", raising=False)
    with pytest.raises(CommandError, match="isolated demo"):
        call_command("seed_demo")
    monkeypatch.setenv("FOODTINDER_DEMO", "1")
    call_command("seed_demo", stdout=StringIO())

    assert Recipe.objects.filter(is_active=True).count() == 24
    assert not Recipe.objects.filter(ingredient_lines__isnull=True).exists()
    assert {
        meal
        for meals in Recipe.objects.exclude(photo="").values_list("meal_types", flat=True)
        for meal in meals
    } == {"breakfast", "lunch", "snack", "dinner"}
    porridge = Recipe.objects.get(slug="demo-apple-oats")
    assert porridge.photo.storage.exists(porridge.photo.name)
    assert porridge.kcal_per_serving is not None and porridge.kcal_per_serving > 0
    assert porridge.estimated_price_rub_per_serving is None
    assert {
        meal for meals in Recipe.objects.values_list("meal_types", flat=True) for meal in meals
    } == {
        "breakfast",
        "lunch",
        "snack",
        "dinner",
    }
    recipe = Recipe.objects.get(slug="demo-cheese-omelette")
    recipe.title = "Мой омлет"
    recipe.save()
    lines = RecipeIngredient.objects.count()
    call_command("seed_demo", stdout=StringIO())
    assert Recipe.objects.count() == 24
    assert RecipeIngredient.objects.count() == lines
    recipe.refresh_from_db()
    assert recipe.title == "Мой омлет"


@pytest.mark.django_db
def test_demo_uses_catalog_ids_without_crossing_units(monkeypatch, settings, tmp_path):
    settings.MEDIA_ROOT = tmp_path
    monkeypatch.setenv("FOODTINDER_DEMO", "1")
    canonical = Ingredient.objects.create(slug="milk", name="Молоко", unit="ml")
    tomatoes = Ingredient.objects.create(slug="tomato", name="Помидоры", unit="g")
    call_command("seed_demo", stdout=StringIO())
    recipe = Recipe.objects.get(slug="demo-apple-oats")
    assert recipe.ingredient_lines.get(ingredient=canonical).quantity == 300
    assert not Ingredient.objects.filter(slug="demo-milk").exists()
    assert not RecipeIngredient.objects.filter(ingredient=tomatoes).exists()
    assert Ingredient.objects.get(slug="tomato-piece").unit == "pcs"

    legacy = Ingredient.objects.create(slug="demo-milk", name=canonical.name, unit=canonical.unit)
    recipe.ingredient_lines.filter(ingredient=canonical).update(ingredient=legacy)
    call_command("seed_demo", stdout=StringIO())
    assert recipe.ingredient_lines.get(ingredient=canonical).quantity == 300
