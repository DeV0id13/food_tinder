from datetime import datetime, timedelta
from uuid import uuid4

from django.db import transaction
from django.http import HttpRequest
from django.utils import timezone

from .models import User
from .rate_limit import limit_auth_attempt

GUEST_SESSION_KEY = "foodtinder_guest_id"
GUEST_EMAIL_DOMAIN = "guest.foodtinder.invalid"
GUEST_TTL = timedelta(days=30)
# Renew the browser/session expiry at most daily; the owner expiry itself is exact.
SESSION_BUFFER = timedelta(days=1)


def purge_expired_guests(*, batch_size: int = 64) -> int:
    with transaction.atomic():
        ids = list(
            User.objects.filter(guest_expires_at__lte=timezone.now())
            .order_by("guest_expires_at", "pk")
            .select_for_update(skip_locked=True)
            .values_list("pk", flat=True)[:batch_size]
        )
        if ids:
            User.objects.filter(pk__in=ids, guest_expires_at__isnull=False).delete()
        return len(ids)


def renew_guest(request: HttpRequest, guest: User, now: datetime) -> None:
    guest.guest_expires_at = now + GUEST_TTL
    guest.save(update_fields=["guest_expires_at"])
    if request.session.get_expiry_date() < guest.guest_expires_at:
        request.session.set_expiry(guest.guest_expires_at + SESSION_BUFFER)


def create_guest(request: HttpRequest) -> User:
    limit_auth_attempt(request, "guest")
    purge_expired_guests()
    now = timezone.now()
    guest = User.objects.create_user(
        email=f"{uuid4().hex}@{GUEST_EMAIL_DOMAIN}",
        password=None,
        guest_expires_at=now + GUEST_TTL,
    )
    request.session.cycle_key()
    request.session[GUEST_SESSION_KEY] = guest.pk
    request.session.set_expiry(now + GUEST_TTL + SESSION_BUFFER)
    return guest
