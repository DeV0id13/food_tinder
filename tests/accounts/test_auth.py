from datetime import date, timedelta
from decimal import Decimal
from unittest.mock import patch

import pytest
from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.db import connection
from django.test.utils import CaptureQueriesContext
from django.utils import timezone
from rest_framework.test import APIClient

from apps.accounts.guests import GUEST_SESSION_KEY
from apps.accounts.models import UserProfile

pytestmark = pytest.mark.django_db

BASE = "/api/v1/auth/"
PASSWORD = "Valid_pass123"
EMPTY_PROFILE = {
    "date_of_birth": None,
    "gender": "",
    "height_cm": None,
    "weight_kg": None,
}


def csrf_client():
    client = APIClient(enforce_csrf_checks=True)
    response = client.get(f"{BASE}session/")
    assert response.status_code == 200
    return client


def csrf_header(client):
    return {"HTTP_X_CSRFTOKEN": client.cookies["csrftoken"].value}


def create_user(email="reader@example.com"):
    return get_user_model().objects.create_user(email=email, password=PASSWORD)


def test_register_promotes_guest_in_place_and_logs_in():
    client = csrf_client()
    guest_id = client.get(f"{BASE}session/").json()["id"]
    old_session = client.cookies["sessionid"].value
    old_csrf = client.cookies["csrftoken"].value
    response = client.post(
        f"{BASE}register/",
        {"first_name": "Иван", "email": " Reader@Example.COM ", "password": PASSWORD},
        format="json",
        **csrf_header(client),
    )

    assert response.status_code == 201
    user = get_user_model().objects.get(email="reader@example.com")
    assert user.pk == guest_id
    assert response.json() == {
        "authenticated": True,
        "id": user.pk,
        "email": user.email,
        "first_name": "Иван",
    }
    assert not user.is_guest
    assert client.cookies["sessionid"].value != old_session
    assert client.cookies["csrftoken"].value != old_csrf
    assert GUEST_SESSION_KEY not in client.session
    assert user.first_name == "Иван"
    assert user.check_password(PASSWORD)
    assert user.password != PASSWORD
    assert UserProfile.objects.filter(user=user).exists()
    assert "no-store" in response["Cache-Control"]
    assert client.get(f"{BASE}session/").json() == {
        "authenticated": True,
        "id": user.pk,
        "email": user.email,
    }
    old_browser = APIClient()
    old_browser.cookies["sessionid"] = old_session
    assert old_browser.get(f"{BASE}account/").status_code == 403


def test_register_rolls_back_guest_promotion_when_profile_creation_fails():
    client = csrf_client()
    guest_id = client.get(f"{BASE}session/").json()["id"]
    with patch("apps.accounts.services.UserProfile.objects.create", side_effect=RuntimeError):
        with pytest.raises(RuntimeError):
            client.post(
                f"{BASE}register/",
                {"first_name": "Иван", "email": "reader@example.com", "password": PASSWORD},
                format="json",
                **csrf_header(client),
            )
    assert get_user_model().objects.get(pk=guest_id).is_guest
    assert not get_user_model().objects.filter(guest_expires_at__isnull=True).exists()
    assert not UserProfile.objects.exists()


def test_duplicate_email_with_different_case_is_field_error():
    create_user()
    client = csrf_client()
    response = client.post(
        f"{BASE}register/",
        {"first_name": "Иван", "email": "READER@EXAMPLE.COM", "password": PASSWORD},
        format="json",
        **csrf_header(client),
    )
    assert response.status_code == 400
    assert set(response.json()) == {"email"}
    assert get_user_model().objects.filter(guest_expires_at__isnull=True).count() == 1


def test_case_insensitive_db_constraint_error_is_mapped_to_email():
    # bulk_create bypasses User.save(), leaving mixed case to exercise lower(email).
    get_user_model().objects.bulk_create([get_user_model()(email="Reader@Example.COM")])
    client = csrf_client()
    guest_id = client.get(f"{BASE}session/").json()["id"]
    response = client.post(
        f"{BASE}register/",
        {"first_name": "Иван", "email": "reader@example.com", "password": PASSWORD},
        format="json",
        **csrf_header(client),
    )

    # The unique constraint rolls back promotion without discarding the guest.
    assert get_user_model().objects.get(pk=guest_id).is_guest
    assert response.status_code == 400
    assert set(response.json()) == {"email"}
    assert get_user_model().objects.filter(guest_expires_at__isnull=True).count() == 1


@pytest.mark.parametrize("password", ["short", "alllowercase_123", "Valid_pass123!"])
def test_register_rejects_invalid_password(password):
    client = csrf_client()
    response = client.post(
        f"{BASE}register/",
        {"first_name": "Иван", "email": "reader@example.com", "password": password},
        format="json",
        **csrf_header(client),
    )
    assert response.status_code == 400
    assert "password" in response.json()
    assert not get_user_model().objects.filter(guest_expires_at__isnull=True).exists()


def test_anonymous_register_requires_csrf():
    client = csrf_client()
    payload = {"first_name": "Иван", "email": "reader@example.com", "password": PASSWORD}
    assert client.post(f"{BASE}register/", payload, format="json").status_code == 403
    assert (
        client.post(
            f"{BASE}register/", payload, format="json", HTTP_X_CSRFTOKEN="wrong"
        ).status_code
        == 403
    )
    assert (
        client.post(f"{BASE}register/", payload, format="json", **csrf_header(client)).status_code
        == 201
    )


def test_login_creates_session_and_rotates_csrf_token():
    user = create_user()
    client = csrf_client()
    old_token = client.cookies["csrftoken"].value
    response = client.post(
        f"{BASE}login/",
        {"email": "READER@EXAMPLE.COM", "password": PASSWORD},
        format="json",
        **csrf_header(client),
    )
    assert response.status_code == 200
    assert response.json() == {"authenticated": True, "id": user.pk, "email": user.email}
    assert client.cookies["sessionid"].value
    assert client.cookies["csrftoken"].value != old_token
    assert client.get(f"{BASE}session/").json() == response.json()
    assert (
        client.post(f"{BASE}logout/", {}, format="json", HTTP_X_CSRFTOKEN=old_token).status_code
        == 403
    )
    assert (
        client.post(f"{BASE}logout/", {}, format="json", **csrf_header(client)).status_code == 204
    )


def test_anonymous_login_requires_csrf():
    create_user()
    client = csrf_client()
    payload = {"email": "reader@example.com", "password": PASSWORD}
    assert client.post(f"{BASE}login/", payload, format="json").status_code == 403
    assert (
        client.post(f"{BASE}login/", payload, format="json", **csrf_header(client)).status_code
        == 200
    )


def test_login_uses_same_error_for_unknown_email_and_wrong_password():
    create_user()
    client = csrf_client()
    errors = []
    for email, password in (
        ("absent@example.com", PASSWORD),
        ("not-an-email", PASSWORD),
        ("reader@example.com", "Wrong_pass123"),
    ):
        response = client.post(
            f"{BASE}login/",
            {"email": email, "password": password},
            format="json",
            **csrf_header(client),
        )
        assert response.status_code == 400
        assert set(response.json()) == {"non_field_errors"}
        errors.append(response.json())
    assert errors[0] == errors[1] == errors[2]
    assert client.get(f"{BASE}session/").json()["authenticated"] is False


def test_logout_and_repeated_anonymous_logout_require_csrf():
    user = create_user()
    client = csrf_client()
    client.force_login(user)
    assert client.post(f"{BASE}logout/", {}, format="json").status_code == 403
    assert (
        client.post(f"{BASE}logout/", {}, format="json", **csrf_header(client)).status_code == 204
    )
    assert client.get(f"{BASE}session/").json()["authenticated"] is False
    assert client.post(f"{BASE}logout/", {}, format="json").status_code == 403
    assert (
        client.post(f"{BASE}logout/", {}, format="json", **csrf_header(client)).status_code == 204
    )


def test_logout_rejects_unknown_fields_without_ending_session():
    user = create_user()
    client = csrf_client()
    client.force_login(user)
    response = client.post(
        f"{BASE}logout/", {"user_id": user.pk}, format="json", **csrf_header(client)
    )
    assert response.status_code == 400
    assert "user_id" in response.json()
    assert client.get(f"{BASE}session/").json()["authenticated"] is True


def test_profile_requires_authentication():
    client = csrf_client()
    assert client.get(f"{BASE}profile/").status_code == 403
    assert (
        client.patch(f"{BASE}profile/", {}, format="json", **csrf_header(client)).status_code == 403
    )


def test_authenticated_profile_patch_requires_csrf():
    user = create_user()
    client = csrf_client()
    client.force_login(user)
    assert client.patch(f"{BASE}profile/", {"height_cm": 180}, format="json").status_code == 403
    assert not UserProfile.objects.filter(user=user).exists()


def test_get_profile_returns_only_own_basic_fields_without_cache():
    user = create_user()
    UserProfile.objects.create(
        user=user,
        date_of_birth=date(1990, 1, 2),
        gender=UserProfile.Gender.FEMALE,
        height_cm=170,
        weight_kg=Decimal("65.25"),
        avatar="avatars/private.png",
    )
    client = csrf_client()
    client.force_login(user)
    response = client.get(f"{BASE}profile/")
    assert response.status_code == 200
    assert response.json() == {
        "date_of_birth": "1990-01-02",
        "gender": "female",
        "height_cm": 170,
        "weight_kg": "65.25",
    }
    assert "no-store" in response["Cache-Control"]


def test_legacy_user_get_is_empty_without_creating_profile_then_patch_creates_it():
    user = create_user()
    client = csrf_client()
    client.force_login(user)
    response = client.get(f"{BASE}profile/")
    assert response.status_code == 200
    assert response.json() == EMPTY_PROFILE
    assert not UserProfile.objects.filter(user=user).exists()

    response = client.patch(
        f"{BASE}profile/", {"height_cm": 181}, format="json", **csrf_header(client)
    )
    assert response.status_code == 200
    assert response.json() == {**EMPTY_PROFILE, "height_cm": 181}
    assert UserProfile.objects.get(user=user).height_cm == 181


def test_patch_profile_updates_full_then_partial():
    user = create_user()
    UserProfile.objects.create(user=user)
    client = csrf_client()
    client.force_login(user)
    response = client.patch(
        f"{BASE}profile/",
        {
            "date_of_birth": "1994-05-06",
            "gender": "other",
            "height_cm": 175,
            "weight_kg": "73.40",
        },
        format="json",
        **csrf_header(client),
    )
    assert response.status_code == 200
    assert response.json() == {
        "date_of_birth": "1994-05-06",
        "gender": "other",
        "height_cm": 175,
        "weight_kg": "73.40",
    }
    response = client.patch(f"{BASE}profile/", {"gender": ""}, format="json", **csrf_header(client))
    assert response.status_code == 200
    assert response.json() == {
        "date_of_birth": "1994-05-06",
        "gender": "",
        "height_cm": 175,
        "weight_kg": "73.40",
    }


@pytest.mark.parametrize(
    ("payload", "field"),
    [
        (
            {"date_of_birth": (timezone.localdate() + timedelta(days=1)).isoformat()},
            "date_of_birth",
        ),
        ({"height_cm": 0}, "height_cm"),
        ({"height_cm": -1}, "height_cm"),
        ({"height_cm": 32768}, "height_cm"),
        ({"weight_kg": "0"}, "weight_kg"),
        ({"weight_kg": "-1.00"}, "weight_kg"),
        ({"weight_kg": "1000.00"}, "weight_kg"),
        ({"gender": "invalid"}, "gender"),
        ({"unknown": "value"}, "unknown"),
        ({"user": 99}, "user"),
        ({"user_id": 99}, "user_id"),
        ({"email": "other@example.com"}, "email"),
        ({"avatar": "avatars/other.png"}, "avatar"),
    ],
)
def test_patch_profile_rejects_invalid_or_forbidden_fields_without_creating_profile(payload, field):
    user = create_user()
    client = csrf_client()
    client.force_login(user)
    response = client.patch(f"{BASE}profile/", payload, format="json", **csrf_header(client))
    assert response.status_code == 400
    assert field in response.json()
    assert not UserProfile.objects.filter(user=user).exists()


def test_profile_is_always_scoped_to_current_user():
    alice = create_user("alice@example.com")
    bob = create_user("bob@example.com")
    UserProfile.objects.create(user=alice, height_cm=160)
    UserProfile.objects.create(user=bob, height_cm=180)
    client = csrf_client()
    client.force_login(bob)
    assert client.get(f"{BASE}profile/").json()["height_cm"] == 180
    response = client.patch(
        f"{BASE}profile/",
        {"user_id": alice.pk, "height_cm": 190},
        format="json",
        **csrf_header(client),
    )
    assert response.status_code == 400
    assert UserProfile.objects.get(user=alice).height_cm == 160
    assert UserProfile.objects.get(user=bob).height_cm == 180
    response = client.patch(
        f"{BASE}profile/", {"height_cm": 185}, format="json", **csrf_header(client)
    )
    assert response.status_code == 200
    assert UserProfile.objects.get(user=alice).height_cm == 160
    assert UserProfile.objects.get(user=bob).height_cm == 185


@pytest.mark.parametrize("name", ["", "   "])
def test_register_requires_nonblank_first_name(name):
    client = csrf_client()
    response = client.post(
        f"{BASE}register/",
        {"first_name": name, "email": "new@example.com", "password": PASSWORD},
        format="json",
        **csrf_header(client),
    )
    assert response.status_code == 400
    assert "first_name" in response.json()
    assert not get_user_model().objects.filter(guest_expires_at__isnull=True).exists()


def test_account_name_updates_are_private_and_require_csrf():
    user = create_user()
    user.first_name = "Старое"
    user.save(update_fields=["first_name"])
    other = create_user("other@example.com")
    client = csrf_client()
    assert client.get(f"{BASE}account/").status_code == 403
    client.force_login(user)
    assert client.get(f"{BASE}account/").json() == {
        "first_name": "Старое",
        "last_name": "",
        "email": user.email,
    }
    assert client.patch(f"{BASE}account/", {"first_name": "Иван"}, format="json").status_code == 403
    response = client.patch(
        f"{BASE}account/",
        {"first_name": "Иван", "last_name": "Иванов"},
        format="json",
        **csrf_header(client),
    )
    assert response.status_code == 200
    assert response.json() == {
        "first_name": "Иван",
        "last_name": "Иванов",
        "email": user.email,
    }
    user.refresh_from_db()
    assert (user.first_name, user.last_name) == ("Иван", "Иванов")
    other.refresh_from_db()
    assert other.first_name == ""


@pytest.mark.parametrize(
    "payload,field",
    [
        ({"first_name": ""}, "first_name"),
        ({"first_name": " "}, "first_name"),
        ({"first_name": "a" * 151}, "first_name"),
        ({"email": "hijack@example.com"}, "email"),
        ({"is_staff": True}, "is_staff"),
        ({"unknown": "value"}, "unknown"),
    ],
)
def test_account_name_patch_rejects_invalid_or_forbidden_fields(payload, field):
    user = create_user()
    client = csrf_client()
    client.force_login(user)
    response = client.patch(f"{BASE}account/", payload, format="json", **csrf_header(client))
    assert response.status_code == 400
    assert field in response.json()


def test_change_email_requires_correct_password_and_updates_session():
    user = create_user()
    client = csrf_client()
    client.force_login(user)
    url = f"{BASE}account/email/"
    payload = {"email": " New@Example.COM ", "current_password": PASSWORD}
    assert client.post(url, payload, format="json").status_code == 403
    wrong = client.post(
        url,
        {**payload, "current_password": "wrong"},
        format="json",
        **csrf_header(client),
    )
    assert wrong.status_code == 400
    assert "current_password" in wrong.json()
    assert client.get(f"{BASE}session/").json()["email"] == user.email
    response = client.post(url, payload, format="json", **csrf_header(client))
    assert response.status_code == 200
    assert response.json()["email"] == "new@example.com"
    user.refresh_from_db()
    assert user.email == "new@example.com"
    assert client.get(f"{BASE}session/").json()["email"] == "new@example.com"
    assert client.get(f"{BASE}account/").json()["email"] == "new@example.com"
    assert "no-store" in response["Cache-Control"]


def test_change_email_conflict_and_forbidden_fields_dont_modify_account():
    user = create_user()
    create_user("taken@example.com")
    client = csrf_client()
    client.force_login(user)
    url = f"{BASE}account/email/"
    response = client.post(
        url,
        {"email": "TAKEN@EXAMPLE.COM", "current_password": PASSWORD},
        format="json",
        **csrf_header(client),
    )
    assert response.status_code == 400
    assert "email" in response.json()
    for payload in [
        {"email": "new@example.com", "current_password": PASSWORD, "is_staff": True},
        {"email": "not-an-email", "current_password": PASSWORD},
        {"email": "new@example.com"},
    ]:
        assert client.post(url, payload, format="json", **csrf_header(client)).status_code == 400
    user.refresh_from_db()
    assert user.email == "reader@example.com"


def test_profile_patch_locks_row_and_writes_only_requested_columns():
    user = create_user()
    UserProfile.objects.create(user=user, weight_kg=Decimal("65.25"))
    client = csrf_client()
    client.force_login(user)
    with CaptureQueriesContext(connection) as queries:
        response = client.patch(
            f"{BASE}profile/", {"height_cm": 181}, format="json", **csrf_header(client)
        )

    assert response.status_code == 200
    sql = [query["sql"] for query in queries.captured_queries]
    assert any("accounts_userprofile" in query and "FOR UPDATE" in query for query in sql)
    writes = [query for query in sql if query.startswith('UPDATE "accounts_userprofile"')]
    assert len(writes) == 1
    assert 'SET "height_cm" =' in writes[0]
    assert '"weight_kg"' not in writes[0]
    assert UserProfile.objects.get(user=user).weight_kg == Decimal("65.25")


def test_stale_browser_identity_cannot_read_or_change_another_account():
    old = create_user("old@example.com")
    current = create_user("current@example.com")
    client = csrf_client()
    client.force_login(current)
    client.get(f"{BASE}session/")
    stale = {"HTTP_X_FOODTINDER_USER_ID": str(old.pk)}
    assert client.get(f"{BASE}account/", **stale).json()["code"] == "session_changed"
    response = client.patch(
        f"{BASE}account/", {"first_name": "Wrong"}, format="json", **csrf_header(client), **stale
    )
    assert response.status_code == 403
    assert "no-store" in response["Cache-Control"]
    current.refresh_from_db()
    assert current.first_name == ""
    expected = {"HTTP_X_FOODTINDER_USER_ID": str(current.pk)}
    assert client.get(f"{BASE}account/", **expected).json()["email"] == current.email
    client.logout()
    assert client.get(f"{BASE}session/", **expected).status_code == 403
    assert client.get(f"{BASE}session/", HTTP_X_FOODTINDER_USER_ID="guest").status_code == 200


def test_guest_expiry_renews_and_expired_data_is_removed_without_touching_accounts():
    registered = create_user()
    client = csrf_client()
    guest_id = client.get(f"{BASE}session/").json()["id"]
    guest = get_user_model().objects.get(pk=guest_id)
    assert guest.is_guest
    assert not guest.has_usable_password()
    assert not guest.is_staff
    assert guest.guest_expires_at > timezone.now() + timedelta(days=29)

    get_user_model().objects.filter(pk=guest_id).update(
        guest_expires_at=timezone.now() + timedelta(minutes=5)
    )
    assert client.get(f"{BASE}session/").json()["id"] == guest_id
    guest.refresh_from_db()
    assert guest.guest_expires_at > timezone.now() + timedelta(days=29)

    get_user_model().objects.filter(pk=guest_id).update(
        guest_expires_at=timezone.now() - timedelta(seconds=1)
    )
    stale = {"HTTP_X_FOODTINDER_USER_ID": f"guest:{guest_id}"}
    assert client.get("/api/v1/preferences/favorites/", **stale).status_code == 403
    new_id = client.get(f"{BASE}session/").json()["id"]
    assert new_id != guest_id
    assert not get_user_model().objects.filter(pk=guest_id).exists()

    get_user_model().objects.filter(pk=new_id).update(
        guest_expires_at=timezone.now() - timedelta(seconds=1)
    )
    call_command("purge_expired_guests")
    assert not get_user_model().objects.filter(pk=new_id).exists()
    assert get_user_model().objects.filter(pk=registered.pk).exists()


def test_guest_headers_are_not_credentials_and_cannot_promote_another_guest():
    first = csrf_client()
    second = csrf_client()
    first_id = first.get(f"{BASE}session/").json()["id"]
    second_id = second.get(f"{BASE}session/").json()["id"]
    assert first_id != second_id
    stale = {"HTTP_X_FOODTINDER_USER_ID": f"guest:{first_id}"}
    assert second.get("/api/v1/preferences/favorites/", **stale).status_code == 403
    response = second.post(
        f"{BASE}register/",
        {"first_name": "Wrong", "email": "wrong@example.com", "password": PASSWORD},
        format="json",
        **csrf_header(second),
        **stale,
    )
    assert response.status_code == 403
    assert (
        get_user_model()
        .objects.filter(pk__in=[first_id, second_id], guest_expires_at__isnull=False)
        .count()
        == 2
    )
