from django.core.management import call_command
from django.core.management.base import BaseCommand

from apps.accounts.guests import purge_expired_guests


class Command(BaseCommand):
    help = "Delete expired guest workspaces and expired Django sessions."

    def handle(self, *args: object, **options: object) -> None:
        total = 0
        while removed := purge_expired_guests():
            total += removed
        call_command("clearsessions")
        self.stdout.write(f"Deleted {total} expired guest workspaces.")
