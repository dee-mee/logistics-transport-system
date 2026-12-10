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


def heading_to(shipment):
    """Where the truck is driving for this shipment: 'pickup', 'dropoff', or None.

    'pickup' only once the driver has started the trip, so a driver who is assigned but
    not yet on duty for it isn't tracked by the customer.
    """
    from dispatch.models import Trip
    from orders.models import Shipment

    if not shipment.vehicle_id:
        return None
    if shipment.status == Shipment.Status.IN_TRANSIT:
        return 'dropoff'
    if shipment.status == Shipment.Status.ASSIGNED and Trip.objects.filter(
        stops__shipment=shipment, status=Trip.Status.IN_PROGRESS,
    ).exists():
        return 'pickup'
    return None


def shipment_eta(shipment):
    """{'eta', 'heading_to', 'remaining_km', 'remaining_minutes', 'on_roads', 'location_at', 'stale'} or None."""
    from tracking.models import VehicleLocationPing

    target = heading_to(shipment)
    lat, lng = (shipment.pickup_lat, shipment.pickup_lng) if target == 'pickup' else (shipment.dropoff_lat, shipment.dropoff_lng)
    if target is None or lat is None:
        return None
    ping = (
        VehicleLocationPing.objects.filter(vehicle_id=shipment.vehicle_id, lat__isnull=False, lng__isnull=False)
        .order_by('-recorded_at').first()
    )
    if ping is None:
        return None

    here = (float(ping.lat), float(ping.lng))
    there = (float(lat), float(lng))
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
        'heading_to': target,
        'remaining_km': round(km, 1),
        'remaining_minutes': max(round((eta - now).total_seconds() / 60), 0),
        'on_roads': on_roads,
        'location_at': ping.recorded_at.isoformat(),
        'stale': now - ping.recorded_at > STALE_AFTER,
    }
