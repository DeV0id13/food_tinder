"""Представление готового списка покупок в файлах. Количества здесь не считаются."""

import csv
import io

from .calculation import ShoppingItem, format_quantity

CSV_HEADER = ("ingredient", "quantity", "unit")
EMPTY_TXT_MESSAGE = "Список покупок пуст"
FORMULA_PREFIXES = ("=", "+", "-", "@")
FORMULA_CONTROL_PREFIXES = ("\t", "\r", "\n")


def protect_csv_text(value: str) -> str:
    """Не даёт табличному редактору выполнить текстовую ячейку как формулу."""
    if value.startswith(FORMULA_CONTROL_PREFIXES) or value.lstrip().startswith(FORMULA_PREFIXES):
        return "'" + value
    return value


def render_csv(items: list[ShoppingItem]) -> bytes:
    buffer = io.StringIO()
    writer = csv.writer(buffer, delimiter=";", quoting=csv.QUOTE_MINIMAL, lineterminator="\r\n")
    writer.writerow(CSV_HEADER)
    for item in items:
        writer.writerow(
            (
                protect_csv_text(item.name),
                format_quantity(item.quantity),
                protect_csv_text(item.unit),
            )
        )
    return buffer.getvalue().encode("utf-8-sig")


def format_txt_quantity(item: ShoppingItem) -> str:
    quantity = format_quantity(item.quantity)
    if item.unit in ("g", "ml") and int(quantity) >= 1000:
        whole, fraction = divmod(int(quantity), 1000)
        suffix = f",{fraction:03d}".rstrip("0") if fraction else ""
        unit = "кг" if item.unit == "g" else "л"
        return f"{whole}{suffix} {unit}"
    unit = {"g": "г", "ml": "мл", "pcs": "шт."}.get(item.unit, item.unit)
    return f"{quantity} {unit}"


def render_txt(items: list[ShoppingItem], purchased: set[int] | None = None) -> bytes:
    if not items:
        return f"{EMPTY_TXT_MESSAGE}\n".encode()
    marks = purchased or set()
    lines = [
        f"[{'x' if item.ingredient_id in marks else '-' if item.partially_purchased else ' '}] "
        f"{item.name} — {format_txt_quantity(item)}"
        for item in items
    ]
    return ("\n".join(lines) + "\n").encode()
