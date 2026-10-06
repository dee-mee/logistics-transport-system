from django.core.management.base import BaseCommand

from organizations.models import Organization
from permissions.defaults import ensure_role_permissions


class Command(BaseCommand):
    help = "Create any missing default role permissions for every organization (existing levels are kept)."

    def handle(self, *args, **options):
        for org in Organization.objects.all():
            created = ensure_role_permissions(org)
            self.stdout.write(f"{org.name}: created {created} missing role permission(s)")
