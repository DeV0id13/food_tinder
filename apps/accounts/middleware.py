from collections.abc import Callable

from django.db import transaction
from django.http import HttpRequest, HttpResponse, JsonResponse
from django.utils import timezone
from django.utils.cache import add_never_cache_headers

from .guests import GUEST_SESSION_KEY, renew_guest
from .models import User


class SessionIdentityMiddleware:
    """Bind API requests to the actual registered or guest session, never to a header."""

    def __init__(self, get_response: Callable[[HttpRequest], HttpResponse]) -> None:
        self.get_response = get_response

    def __call__(self, request: HttpRequest) -> HttpResponse:
        if not request.path_info.startswith("/api/v1/") or request.path_info in {
            "/api/v1/health/",
            "/api/v1/ready/",
        }:
            return self.get_response(request)
        if request.user.is_authenticated:
            return self.dispatch(request)

        guest_id = request.session.get(GUEST_SESSION_KEY)
        if guest_id is None:
            return self.dispatch(request)

        # Serialize guest requests with promotion, deletion and expiry. Django's
        # actual login session is separate; guests never gain admin authentication.
        with transaction.atomic():
            guest = (
                User.objects.select_for_update()
                .filter(pk=guest_id, guest_expires_at__isnull=False, is_active=True)
                .first()
            )
            now = timezone.now()
            if guest is None or (
                guest.guest_expires_at is not None and guest.guest_expires_at <= now
            ):
                if guest is not None:
                    guest.delete()
                if request.path_info == "/api/v1/auth/session/" and request.method == "GET":
                    request.session.pop(GUEST_SESSION_KEY, None)
                    return self.dispatch(request)
                return self.changed()
            request.user = guest
            return self.dispatch(request, guest=guest)

    @staticmethod
    def changed() -> HttpResponse:
        response = JsonResponse(
            {"detail": "The browser session has changed.", "code": "session_changed"},
            status=403,
        )
        add_never_cache_headers(response)
        return response

    def dispatch(self, request: HttpRequest, *, guest: User | None = None) -> HttpResponse:
        expected = request.headers.get("X-FoodTinder-User-ID")
        actual = (
            f"guest:{guest.pk}"
            if guest is not None
            else str(request.user.pk)
            if request.user.is_authenticated
            else "guest"
        )
        if expected is not None and expected != actual:
            return self.changed()
        if guest is not None:
            renew_guest(request, guest, timezone.now())
        response = self.get_response(request)
        if expected is not None or guest is not None:
            add_never_cache_headers(response)
        return response
