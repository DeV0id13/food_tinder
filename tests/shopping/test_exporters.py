import csv
import io
from decimal import Decimal

import pytest

from apps.shopping.calculation import ShoppingItem
from apps.shopping.exporters import protect_csv_text, render_csv, render_txt

ITEMS = [
    ShoppingItem(ingredient_id=11, name="Рис", unit="g", quantity=Decimal("400.000")),
    ShoppingItem(ingredient_id=13, name="Молоко", unit="ml", quantity=Decimal("200")),
]


def parse_csv(content: bytes):
    assert content.startswith(b"\xef\xbb\xbf")
    return list(csv.reader(io.StringIO(content.decode("utf-8-sig")), delimiter=";"))


def test_csv_has_bom_header_and_rows():
    content = render_csv(ITEMS)

    assert content.decode("utf-8-sig").splitlines()[0] == "ingredient;quantity;unit"
    assert parse_csv(content) == [
        ["ingredient", "quantity", "unit"],
        ["Рис", "400", "g"],
        ["Молоко", "200", "ml"],
    ]


def test_empty_csv_contains_header_only():
    assert parse_csv(render_csv([])) == [["ingredient", "quantity", "unit"]]


def test_txt_lines():
    assert render_txt(ITEMS).decode("utf-8") == "[ ] Рис — 400 г\n[ ] Молоко — 200 мл\n"
    assert render_txt(ITEMS, {11}).decode("utf-8") == "[x] Рис — 400 г\n[ ] Молоко — 200 мл\n"


def test_empty_txt_has_message():
    assert render_txt([]).decode("utf-8") == "Список покупок пуст\n"


def test_csv_escapes_separators_quotes_and_newlines():
    name = 'Соус "Острый"; с перцем\nи солью'
    content = render_csv([ShoppingItem(1, name, "g", Decimal("1"))])

    assert parse_csv(content) == [["ingredient", "quantity", "unit"], [name, "1", "g"]]
    assert '"Соус ""Острый""; с перцем' in content.decode("utf-8-sig")


@pytest.mark.parametrize(
    "name",
    [
        "=1+1",
        "+79990000000",
        "-2+3",
        "@SUM(A1)",
        '=HYPERLINK("http://example.com";"x")',
        "  =1+1",
        "\t=1+1",
        "\r=1+1",
    ],
)
def test_csv_neutralizes_formulas(name):
    [_, row] = parse_csv(render_csv([ShoppingItem(1, name, "g", Decimal("1"))]))

    assert row[0] == "'" + name
    assert row[1:] == ["1", "g"]


@pytest.mark.parametrize("value", ["Рис", "Масло 82%", "Сыр 'Российский'", "1=1", ""])
def test_safe_text_is_not_changed(value):
    assert protect_csv_text(value) == value


def test_all_export_formats_show_rounded_up_whole_grams_millilitres_and_pieces():
    items = [
        ShoppingItem(1, "Чеснок", "g", Decimal("9.500")),
        ShoppingItem(2, "Лимон", "pcs", Decimal("2.333")),
        ShoppingItem(3, "Вода", "ml", Decimal("2128.333")),
    ]
    rows = parse_csv(render_csv(items))
    assert rows == [
        ["ingredient", "quantity", "unit"],
        ["Чеснок", "10", "g"],
        ["Лимон", "3", "pcs"],
        ["Вода", "2129", "ml"],
    ]
    assert render_txt(items).decode("utf-8") == (
        "[ ] Чеснок — 10 г\n[ ] Лимон — 3 шт.\n[ ] Вода — 2,129 л\n"
    )


@pytest.mark.parametrize(
    ("quantity", "unit", "expected"),
    [
        (999, "g", "999 г"),
        (1000, "g", "1 кг"),
        (1254, "g", "1,254 кг"),
        (1001, "ml", "1,001 л"),
        (2, "pcs", "2 шт."),
    ],
)
def test_txt_matches_screen_units(quantity, unit, expected):
    item = ShoppingItem(1, "Продукт", unit, Decimal(quantity))
    assert render_txt([item]).decode() == f"[ ] Продукт — {expected}\n"
