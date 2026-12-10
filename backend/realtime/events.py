"""Publish events to connected screens.

Everything here is fire-and-forget: if Redis is down the request that caused the event
still succeeds, and screens catch up from their periodic refresh.
"""
import logging
from datetime import timedelta

from asgiref.sync import async_to_sync
from channels.layers import get_channel_layer
from django.core.cache import cache

from . import groups

logger = logging.getLogger(__name__)

# Recomputing a road route on every 15-second ping would hammer the routing server;
# an ETA a minute old is still accurate to within a minute.
ETA_REFRESH = timedelta(seconds=60)


def publish(group, event_type, data):
    layer = get_channel_layer()
    if layer is None:
        return
    try:
        async_to_sync(layer.group_send)(group, {'type': 'broadcast', 'event': event_type, 'data': data})
    except Exception as exc:
        logger.warning("Real-time publish to %s failed: %s", group, exc)


def vehicle_payload(ping):
    """Same shape as one row of /tracking/location-pings/live_map/."""
    vehicle = ping.vehicle
    on_trip = ping.status_update == 'on_trip' or bool(ping.trip_id)
    return {
        'vehicle_id': str(vehicle.id),
        'plate_number': vehicle.plate_number,
        'lat': float(ping.lat),
        'lng': float(ping.lng),
        'speed_kmh': float(ping.speed_kmh) if ping.speed_kmh is not None else None,
        'heading_deg': float(ping.heading_deg) if ping.heading_deg is not None else None,
        'status': 'on_trip' if on_trip else vehicle.status,
        'driver_name': (ping.driver.user.get_full_name() or ping.driver.user.username) if ping.driver_id else None,
        'last_update': ping.recorded_at.isoformat(),
        'vehicle_type': vehicle.vehicle_type,
        'address': ping.address,
        'accuracy_m': ping.accuracy_m,
        'status_update': ping.status_update,
    }


def cached_eta(shipment, force=False):
    """The shipment's ETA, recomputed at most once a minute."""
    from orders.eta import shipment_eta

    key = f"realtime:eta:{shipment.id}"
    if not force:
        cached = cache.get(key)
        if cached is not None:
            return cached or None
    eta = shipment_eta(shipment)
    cache.set(key, eta or {}, int(ETA_REFRESH.total_seconds()))
    return eta


def publish_location(ping):
    if ping.lat is None or ping.lng is None:
        return
    if ping.organization_id:
        publish(groups.org_fleet(ping.organization_id), 'vehicle.location', vehicle_payload(ping))

    if ping.trip_id:
        from orders.models import Shipment
        from orders.eta import heading_to
        shipment = Shipment.objects.filter(id=ping.trip_id).first()
        if shipment and heading_to(shipment):
            publish(groups.tracking(shipment.tracking_code), 'shipment.location', {
                'current_location': {'lat': float(ping.lat), 'lng': float(ping.lng), 'recorded_at': ping.recorded_at.isoformat(),
                                     'heading': float(ping.heading_deg) if ping.heading_deg is not None else None},
                'eta': cached_eta(shipment),
            })


def publish_notification(notification):
    publish(groups.user(notification.user_id), 'notification', {
        'id': str(notification.id),
        'type': notification.type,
        'title': notification.title,
        'message': notification.message,
        'related_object_type': notification.related_object_type,
        'related_object_id': str(notification.related_object_id) if notification.related_object_id else None,
        'created_at': notification.created_at.isoformat(),
    })


def publish_alert(alert):
    if not alert.organization_id:
        return
    publish(groups.org_fleet(alert.organization_id), 'alert', {
        'id': str(alert.id),
        'alert_type': alert.alert_type,
        'severity': alert.severity,
        'status': alert.status,
        'title': alert.title,
        'description': alert.description,
        'lat': float(alert.lat) if alert.lat is not None else None,
        'lng': float(alert.lng) if alert.lng is not None else None,
        'address': alert.address,
        'accuracy_m': alert.accuracy_m,
        'location_at': alert.location_at.isoformat() if alert.location_at else None,
        'driver_name': (alert.driver.user.get_full_name() or alert.driver.user.username) if alert.driver_id else None,
        'vehicle_plate': alert.vehicle.plate_number if alert.vehicle_id else None,
        'created_at': alert.created_at.isoformat(),
    })


def publish_shipment_status(shipment):
    from orders.models import Shipment

    data = {
        'status': shipment.status,
        'status_display': shipment.get_status_display(),
        'delivered_at': shipment.delivered_at.isoformat() if shipment.delivered_at else None,
        'eta': cached_eta(shipment, force=True) if shipment.status == Shipment.Status.IN_TRANSIT else None,
    }
    publish(groups.tracking(shipment.tracking_code), 'shipment.status', data)
    if shipment.organization_id:
        publish(groups.org_fleet(shipment.organization_id), 'shipment.status',
                {'id': str(shipment.id), 'tracking_code': shipment.tracking_code, **data})
