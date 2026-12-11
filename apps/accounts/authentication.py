from rest_framework.exceptions import NotAuthenticated
from rest_framework.request import Request

from .models import User


def authenticated_user(request: Request) -> User:
    user = request.user
    if not isinstance(user, User):
        raise NotAuthenticated()
    return user


def registered_user(request: Request) -> User:
    user = authenticated_user(request)
    if user.is_guest:
        raise NotAuthenticated("Create an account to manage account details.")
    return user
