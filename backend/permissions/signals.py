from django.db.models.signals import post_save
from django.dispatch import receiver

from .defaults import ensure_role_permissions


@receiver(post_save, sender='organizations.Organization')
def seed_role_permissions(sender, instance, created, **kwargs):
    if created:
        ensure_role_permissions(instance)
