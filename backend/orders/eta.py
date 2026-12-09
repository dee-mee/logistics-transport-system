"""Estimated arrival for shipments on the road.

The estimate runs from the vehicle's last reported position to the drop-off along the
truck road network (routes.road_network), so it honours the same road restrictions as
route planning. It is measured from when that position was reported: a truck that
reported 20 minutes ago has been driving since, so its ETA does not slip just because
nobody refreshed the page.
"""
from datetime import timedelta

from django.utils import timezone

from routes import planning, road_network

# A position older than this says little about where the truck is now
STALE_AFTER = timedelta(minutes=45)


def shipment_eta(shipment):
    """{'eta', 'remaining_km', 'remaining_minutes', 'on_roads', 'location_at', 'stale'} or None."""
    from orders.models import Shipment
    from tracking.models import VehicleLocationPing

    if shipment.status != Shipment.Status.IN_TRANSIT or shipment.dropoff_lat is None or not shipment.vehicle_id:
        return None
    ping = (
        VehicleLocationPing.objects.filter(vehicle_id=shipment.vehicle_id, lat__isnull=False, lng__isnull=False)
        .order_by('-recorded_at').first()
    )
    if ping is None:
        return None

    here = (float(ping.lat), float(ping.lng))
    there = (float(shipment.dropoff_lat), float(shipment.dropoff_lng))
    route = road_network.truck_route([here, there])
    if route:
        km, minutes, on_roads = route['km'], route['minutes'], True
    else:
        km = planning.haversine_km(*here, *there) * planning.ROAD_FACTOR
        minutes, on_roads = planning.estimate_minutes(km), False

    now = timezone.now()
    eta = max(ping.recorded_at + timedelta(minutes=minutes), now)
    return {
        'eta': eta.isoformat(),
        'remaining_km': round(km, 1),
        'remaining_minutes': max(round((eta - now).total_seconds() / 60), 0),
        'on_roads': on_roads,
        'location_at': ping.recorded_at.isoformat(),
        'stale': now - ping.recorded_at > STALE_AFTER,
    }
