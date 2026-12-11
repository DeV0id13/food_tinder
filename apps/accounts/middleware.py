from collections.abc import Callable

from django.http import HttpRequest, HttpResponse, JsonResponse
from django.utils.cache import add_never_cache_headers


class SessionIdentityMiddleware:
    """Reject stale browser tabs without trusting the header for authentication."""

    def __init__(self, get_response: Callable[[HttpRequest], HttpResponse]) -> None:
        self.get_response = get_response

    def __call__(self, request: HttpRequest) -> HttpResponse:
        expected = request.headers.get("X-FoodTinder-User-ID")
        if expected is None or not request.path_info.startswith("/api/v1/"):
            return self.get_response(request)

        actual = str(request.user.pk) if request.user.is_authenticated else "guest"
        response: HttpResponse
        if expected != actual:
            response = JsonResponse(
                {"detail": "The browser session has changed.", "code": "session_changed"},
                status=403,
            )
        else:
            response = self.get_response(request)
        add_never_cache_headers(response)
        return response
