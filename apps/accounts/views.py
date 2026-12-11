import logging

from django.contrib.auth import authenticate, get_user_model
from django.contrib.auth import login as django_login
from django.contrib.auth import logout as django_logout
from django.contrib.auth.models import AnonymousUser
from django.db import transaction
from django.views.decorators.cache import never_cache
from django.views.decorators.csrf import ensure_csrf_cookie
from drf_spectacular.utils import extend_schema
from rest_framework import serializers, status
from rest_framework.authentication import SessionAuthentication
from rest_framework.decorators import api_view, permission_classes
from rest_framework.permissions import AllowAny
from rest_framework.request import Request
from rest_framework.response import Response

from common.schema import (
    CSRF_REQUIRED,
    RATE_LIMITED,
    RETRY_AFTER,
    SESSION_REQUIRED,
    VALIDATION_ERROR,
)

from .authentication import registered_user
from .guests import GUEST_SESSION_KEY, create_guest
from .models import User, UserProfile
from .rate_limit import limit_auth_attempt
from .serializers import (
    AccountNamesSerializer,
    AccountSerializer,
    ChangeEmailSerializer,
    LoginSerializer,
    LogoutSerializer,
    ProfileSerializer,
    RegisteredUserSerializer,
    RegisterSerializer,
    SessionSerializer,
)
from .services import change_user_email, register_user

logger = logging.getLogger("foodtinder.auth")


def _require_csrf(request: Request) -> None:
    # SessionAuthentication checks authenticated requests; anonymous requests need this too.
    SessionAuthentication().enforce_csrf(request)


def _session_data(user: User | AnonymousUser) -> dict[str, bool | int | str | None]:
    if isinstance(user, AnonymousUser):
        return {"authenticated": False, "id": None, "email": None}
    return {
        "authenticated": not user.is_guest,
        "id": user.pk,
        "email": None if user.is_guest else user.email,
    }


@never_cache
@ensure_csrf_cookie
@extend_schema(
    parameters=[RETRY_AFTER],
    responses={200: SessionSerializer, 429: RATE_LIMITED},
    summary="Состояние аккаунта или создание гостевого пространства и CSRF-cookie",
)
@api_view(["GET"])
@permission_classes([AllowAny])
def session(request: Request) -> Response:
    user = request.user
    if isinstance(user, AnonymousUser):
        user = create_guest(request)
    return Response(_session_data(user))


@never_cache
@extend_schema(
    request=RegisterSerializer,
    parameters=[RETRY_AFTER],
    responses={
        201: RegisteredUserSerializer,
        400: VALIDATION_ERROR,
        403: CSRF_REQUIRED,
        429: RATE_LIMITED,
    },
    summary="Регистрация с сохранением гостевых данных и автоматическим входом",
)
@api_view(["POST"])
@permission_classes([AllowAny])
def register(request: Request) -> Response:
    _require_csrf(request)
    limit_auth_attempt(request, "register")
    serializer = RegisterSerializer(data=request.data)
    serializer.is_valid(raise_exception=True)
    current = request.user
    if isinstance(current, User) and not current.is_guest:
        raise serializers.ValidationError({"non_field_errors": ["Log out before registering."]})
    guest = current if isinstance(current, User) else None
    with transaction.atomic():
        user = register_user(**serializer.validated_data, guest=guest)
        request.session.pop(GUEST_SESSION_KEY, None)
        django_login(request, user, backend="django.contrib.auth.backends.ModelBackend")
        request.session.set_expiry(None)
    logger.info("registration_succeeded")
    return Response(
        {**_session_data(user), "first_name": user.first_name},
        status=status.HTTP_201_CREATED,
    )


@never_cache
@extend_schema(
    request=LoginSerializer,
    parameters=[RETRY_AFTER],
    responses={
        200: SessionSerializer,
        400: VALIDATION_ERROR,
        403: CSRF_REQUIRED,
        429: RATE_LIMITED,
    },
    summary="Вход с установкой сессии и ротацией CSRF-cookie",
)
@api_view(["POST"])
@permission_classes([AllowAny])
def login(request: Request) -> Response:
    _require_csrf(request)
    limit_auth_attempt(request, "login")
    serializer = LoginSerializer(data=request.data)
    serializer.is_valid(raise_exception=True)
    user = authenticate(
        request=request,
        email=serializer.validated_data["email"],
        password=serializer.validated_data["password"],
    )
    if user is None or user.is_guest:
        raise serializers.ValidationError({"non_field_errors": ["Invalid credentials."]})
    guest = request.user
    with transaction.atomic():
        request.session.pop(GUEST_SESSION_KEY, None)
        django_login(request, user)
        request.session.set_expiry(None)
        if isinstance(guest, User) and guest.is_guest:
            User.objects.filter(pk=guest.pk, guest_expires_at__isnull=False).delete()
    logger.info("login_succeeded")
    return Response(_session_data(user))


@never_cache
@extend_schema(
    request=None,
    responses={204: None, 400: VALIDATION_ERROR, 403: CSRF_REQUIRED},
    summary="Выход из сессии без тела запроса",
)
@api_view(["POST"])
@permission_classes([AllowAny])
def logout(request: Request) -> Response:
    _require_csrf(request)
    serializer = LogoutSerializer(data=request.data)
    serializer.is_valid(raise_exception=True)
    guest = request.user
    with transaction.atomic():
        django_logout(request)
        if isinstance(guest, User) and guest.is_guest:
            User.objects.filter(pk=guest.pk, guest_expires_at__isnull=False).delete()
    return Response(status=status.HTTP_204_NO_CONTENT)


@never_cache
@extend_schema(methods=["GET"], responses={200: ProfileSerializer, 403: SESSION_REQUIRED})
@extend_schema(
    methods=["PATCH"],
    request=ProfileSerializer,
    responses={200: ProfileSerializer, 400: VALIDATION_ERROR, 403: SESSION_REQUIRED},
)
@api_view(["GET", "PATCH"])
def profile(request: Request) -> Response:
    user = registered_user(request)
    if request.method == "GET":
        current_profile = UserProfile.objects.filter(user=user).first()
        return Response(ProfileSerializer(current_profile or UserProfile()).data)

    serializer = ProfileSerializer(data=request.data, partial=True)
    serializer.is_valid(raise_exception=True)
    with transaction.atomic():
        current_profile, _ = UserProfile.objects.select_for_update().get_or_create(user=user)
        for field, value in serializer.validated_data.items():
            setattr(current_profile, field, value)
        if serializer.validated_data:
            current_profile.save(update_fields=list(serializer.validated_data))
    return Response(ProfileSerializer(current_profile).data)


def _account_data(user: User) -> dict[str, str]:
    return {"first_name": user.first_name, "last_name": user.last_name, "email": user.email}


@never_cache
@extend_schema(methods=["GET"], responses={200: AccountSerializer, 403: SESSION_REQUIRED})
@extend_schema(
    methods=["PATCH"],
    request=AccountNamesSerializer,
    responses={200: AccountSerializer, 400: VALIDATION_ERROR, 403: SESSION_REQUIRED},
)
@api_view(["GET", "PATCH"])
def account(request: Request) -> Response:
    if request.method == "GET":
        return Response(_account_data(registered_user(request)))

    serializer = AccountNamesSerializer(data=request.data, partial=True)
    serializer.is_valid(raise_exception=True)
    with transaction.atomic():
        user = get_user_model().objects.select_for_update().get(pk=registered_user(request).pk)
        for field, value in serializer.validated_data.items():
            setattr(user, field, value)
        if serializer.validated_data:
            user.save(update_fields=list(serializer.validated_data))
    return Response(_account_data(user))


@never_cache
@extend_schema(
    request=ChangeEmailSerializer,
    responses={200: AccountSerializer, 400: VALIDATION_ERROR, 403: SESSION_REQUIRED},
    summary="Смена email по текущему паролю",
)
@api_view(["POST"])
def change_email(request: Request) -> Response:
    serializer = ChangeEmailSerializer(data=request.data)
    serializer.is_valid(raise_exception=True)
    current_user = registered_user(request)
    user = change_user_email(
        current_user.pk,
        serializer.validated_data["email"],
        serializer.validated_data["current_password"],
    )
    current_user.email = user.email
    return Response(_account_data(user))
