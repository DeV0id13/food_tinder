from django.urls import path, register_converter

from .services import ShoppingScope
from .views import clear_purchases, purchase, shopping_list, shopping_list_export


class ShoppingScopeConverter:
    regex = "all|[0-9]+"

    def to_python(self, value: str) -> ShoppingScope:
        return "all" if value == "all" else int(value)

    def to_url(self, value: ShoppingScope) -> str:
        return str(value)


register_converter(ShoppingScopeConverter, "shopping_scope")

app_name = "shopping"

urlpatterns = [
    path("", shopping_list, name="shopping-list"),
    path("export/", shopping_list_export, name="shopping-list-export"),
    path("<shopping_scope:plan_id>/purchases/", clear_purchases, name="clear-purchases"),
    path("<shopping_scope:plan_id>/purchases/<int:ingredient_id>/", purchase, name="purchase"),
]
