"""Measure one owner's archive with concurrent all-list reads and purchase writes."""

# Django must initialize its model registry before importing application models.
# ruff: noqa: E402

import argparse
import json
import os
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from datetime import date
from http.cookiejar import CookieJar
from statistics import median, quantiles
from threading import Barrier
from time import perf_counter
from urllib.request import HTTPCookieProcessor, Request, build_opener
from uuid import uuid4

import django

os.environ.setdefault("DJANGO_SETTINGS_MODULE", "config.settings")
if not (
    os.environ.get("FOODTINDER_DEMO") == "1"
    and os.environ.get("POSTGRES_DB") in {"foodtinder_demo", "foodtinder_polish"}
    and os.environ.get("POSTGRES_HOST") in {"postgres", "127.0.0.1"}
):
    raise SystemExit("Use an isolated demo database.")
django.setup()

from django.conf import settings
from django.contrib.auth import BACKEND_SESSION_KEY, HASH_SESSION_KEY, SESSION_KEY, get_user_model
from django.contrib.sessions.backends.db import SessionStore
from django.db import transaction
from django.utils import timezone

from apps.accounts.guests import GUEST_SESSION_KEY, GUEST_TTL
from apps.catalog.models import Recipe
from apps.planning.models import MealPlan, MealPlanSlot

MEALS = ("breakfast", "lunch", "snack", "dinner")


def run(origin, size, rounds, guest):
    candidates = {
        meal: list(
            Recipe.objects.filter(is_active=True, meal_types__contains=[meal])
            .order_by("pk")
            .values_list("pk", flat=True)[:7]
        )
        for meal in MEALS
    }
    if not all(candidates.values()):
        raise SystemExit("Seed the demo catalog before running the benchmark.")
    user = get_user_model().objects.create_user(
        email=f"ftbench-archive-{uuid4().hex}@example.test",
        guest_expires_at=timezone.now() + GUEST_TTL if guest else None,
    )
    session = SessionStore()
    if guest:
        session[GUEST_SESSION_KEY] = user.pk
        session.set_expiry(30 * 24 * 3600)
    else:
        session[SESSION_KEY] = str(user.pk)
        session[BACKEND_SESSION_KEY] = settings.AUTHENTICATION_BACKENDS[0]
        session[HASH_SESSION_KEY] = user.get_session_auth_hash()
    session.create()
    try:
        with transaction.atomic():
            plans = MealPlan.objects.bulk_create(
                MealPlan(
                    user=user, start_date=date.today(), duration_days=7, enabled_meals=list(MEALS)
                )
                for _ in range(size)
            )
            MealPlanSlot.objects.bulk_create(
                (
                    MealPlanSlot(
                        plan=plan,
                        day_index=day,
                        meal_type=meal,
                        servings=2,
                        recipe_id=candidates[meal][(index + day) % len(candidates[meal])],
                    )
                    for index, plan in enumerate(plans)
                    for day in range(7)
                    for meal in MEALS
                ),
                batch_size=1000,
            )
        path = "/api/v1/shopping-list/"
        owner = f"guest:{user.pk}" if guest else str(user.pk)

        def client():
            jar = CookieJar()
            opener = build_opener(HTTPCookieProcessor(jar))
            base_cookie = f"{settings.SESSION_COOKIE_NAME}={session.session_key}"
            with opener.open(
                Request(origin + "/api/v1/auth/session/", headers={"Cookie": base_cookie}),
                timeout=60,
            ) as response:
                response.read()
            csrf = next(cookie.value for cookie in jar if cookie.name == settings.CSRF_COOKIE_NAME)

            def call(path, payload=None):
                headers = {
                    "Cookie": f"{base_cookie}; {settings.CSRF_COOKIE_NAME}={csrf}",
                    "X-CSRFToken": csrf,
                    "X-FoodTinder-User-ID": owner,
                    "Origin": origin,
                }
                data = None
                if payload is not None:
                    headers["Content-Type"] = "application/json"
                    data = json.dumps(payload).encode()
                start = perf_counter()
                with opener.open(
                    Request(
                        origin + path, headers=headers, data=data, method="PUT" if data else "GET"
                    ),
                    timeout=90,
                ) as response:
                    body = response.read()
                    return (
                        response.status,
                        1000 * (perf_counter() - start),
                        json.loads(body) if body else {},
                    )

            return call

        call = client()
        _, _, archive = call(f"{path}?plan_id=all")
        _, _, single = call(f"{path}?plan_id={plans[0].pk}")
        marks = {item["ingredient_id"]: item for item in archive["items"]}
        common = next(item for item in single["items"] if item["ingredient_id"] in marks)
        barrier = Barrier(5, timeout=120)

        def worker(kind):
            request = client()
            barrier.wait()
            rows = []
            for index in range(rounds):
                if kind == "read":
                    result = request(f"{path}?plan_id=all")
                else:
                    plan_id = "all" if kind == "write-all" else plans[0].pk
                    item = marks[common["ingredient_id"]] if plan_id == "all" else common
                    result = request(
                        f"{path}{plan_id}/purchases/{item['ingredient_id']}/",
                        {
                            "purchased": index % 2 == 0,
                            "quantity_version": item["quantity_version"],
                        },
                    )
                rows.append(result[:2])
            return kind, rows

        observations = {}
        with ThreadPoolExecutor(max_workers=5) as pool:
            for kind, rows in pool.map(worker, ("read", "read", "read", "write-all", "write-one")):
                observations.setdefault(kind, []).extend(rows)
        for kind, rows in observations.items():
            timings = [ms for _, ms in rows]
            print(
                json.dumps(
                    {
                        "plans": size,
                        "guest": guest,
                        "operation": kind,
                        "status": dict(Counter(status for status, _ in rows)),
                        "p50_ms": round(median(timings), 1),
                        "p95_ms": round(quantiles(timings, n=20, method="inclusive")[18], 1),
                    }
                ),
                flush=True,
            )
    finally:
        session.delete()
        user.delete()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--origin", default="http://127.0.0.1:8080")
    parser.add_argument("--sizes", nargs="+", type=int, default=[32, 128, 512])
    parser.add_argument("--rounds", type=int, default=8)
    parser.add_argument("--guest", action="store_true")
    args = parser.parse_args()
    if (
        not args.origin.startswith("http://127.0.0.1:")
        or not args.origin.rsplit(":", 1)[1].isdigit()
    ):
        parser.error("Use a numeric loopback HTTP port.")
    if not 2 <= args.rounds <= 50 or not all(1 <= size <= 1000 for size in args.sizes):
        parser.error("Use 2–50 rounds and 1–1000 plans.")
    for size in args.sizes:
        run(args.origin, size, args.rounds, args.guest)
