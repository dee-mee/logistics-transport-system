"""Publish model changes to connected screens once the database transaction commits."""
from django.db import transaction
from django.db.models.signals import post_save, pre_save
from django.dispatch import receiver

from . import events


@receiver(post_save, sender='tracking.VehicleLocationPing')
def location_reported(sender, instance, created, **kwargs):
    if created:
        transaction.on_commit(lambda: events.publish_location(instance))


@receiver(post_save, sender='notifications.Notification')
def notification_created(sender, instance, created, **kwargs):
    if created and instance.channel == 'in_app':
        transaction.on_commit(lambda: events.publish_notification(instance))


@receiver(post_save, sender='tracking.GPSAlert')
def alert_changed(sender, instance, **kwargs):
    transaction.on_commit(lambda: events.publish_alert(instance))


@receiver(pre_save, sender='orders.Shipment')
def remember_shipment_status(sender, instance, **kwargs):
    if instance.pk:
        instance._previous_status = sender.objects.filter(pk=instance.pk).values_list('status', flat=True).first()
    else:
        instance._previous_status = None


@receiver(post_save, sender='orders.Shipment')
def shipment_status_changed(sender, instance, created, **kwargs):
    if not created and getattr(instance, '_previous_status', None) != instance.status:
        transaction.on_commit(lambda: events.publish_shipment_status(instance))
