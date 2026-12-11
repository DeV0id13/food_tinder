from decimal import Decimal
from typing import Any

from django.conf import settings
from django.contrib.auth.models import AbstractUser
from django.core.validators import MinValueValidator
from django.db import models
from django.db.models.functions import Lower

from .managers import UserManager


class User(AbstractUser):
    username = None  # type: ignore[assignment]  # Email-only login intentionally omits username.
    email = models.EmailField("email address", unique=True)
    guest_expires_at = models.DateTimeField(null=True, blank=True, db_index=True, editable=False)

    USERNAME_FIELD = "email"
    REQUIRED_FIELDS = []
    # The custom email-only manager deliberately replaces AbstractUser's default manager.
    objects = UserManager()  # type: ignore[assignment,misc]

    class Meta:
        constraints = [
            models.UniqueConstraint(Lower("email"), name="accounts_user_email_ci_unique"),
            models.CheckConstraint(
                condition=~models.Q(email=""), name="accounts_user_email_not_empty"
            ),
            models.CheckConstraint(
                condition=models.Q(guest_expires_at__isnull=True)
                | models.Q(is_staff=False, is_superuser=False),
                name="accounts_guest_not_staff",
            ),
        ]

    @property
    def is_guest(self) -> bool:
        return self.guest_expires_at is not None

    def save(self, *args: Any, **kwargs: Any) -> None:
        self.email = type(self).objects.normalize_email(self.email)
        super().save(*args, **kwargs)

    def __str__(self) -> str:
        return self.email


class UserProfile(models.Model):
    class Gender(models.TextChoices):
        FEMALE = "female", "Female"
        MALE = "male", "Male"
        OTHER = "other", "Other"
        UNSPECIFIED = "unspecified", "Prefer not to say"

    user = models.OneToOneField(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="profile"
    )
    date_of_birth = models.DateField(null=True, blank=True)
    gender = models.CharField(max_length=16, choices=Gender.choices, blank=True)
    height_cm = models.PositiveSmallIntegerField(
        null=True, blank=True, validators=[MinValueValidator(1)]
    )
    weight_kg = models.DecimalField(
        max_digits=5,
        decimal_places=2,
        null=True,
        blank=True,
        validators=[MinValueValidator(Decimal("0.01"))],
    )
    avatar = models.ImageField(upload_to="avatars/%Y/%m/", blank=True)

    def __str__(self) -> str:
        return f"Profile: {self.user.email}"


class AuthRateBucket(models.Model):
    # HMAC of operation and normalized client IP. Addresses are not stored.
    key = models.CharField(max_length=64, primary_key=True)
    expires_at = models.DateTimeField(db_index=True)
    attempts = models.PositiveIntegerField(default=0)
