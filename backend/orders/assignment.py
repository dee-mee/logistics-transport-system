"""Suggest the best driver for a shipment, like a ride-hailing dispatch, but the dispatcher decides.

A driver is a candidate when they could legally and physically do the job now:
not blocked by compliance (expired license, suspended...), not already on an active
shipment, and with an assigned vehicle that is fit to drive and big enough for the load.
Candidates are ranked by how soon they can reach the pickup on truck roads, from their
last reported position. Drivers with no recent position are listed after those with one.
"""
from datetime import timedelta

from django.db.models import OuterRef, Subquery
from django.utils import timezone

from routes import planning, road_network

ROAD_CHECK_LIMIT = 5  # ask the routing server only about the nearest few by straight line
STALE_POSITION = timedelta(hours=2)


def suggest_drivers(shipment, limit=8):
    from dispatch.lifecycle import ACTIVE_SHIPMENT_STATUSES
    from fleet.compliance import driver_blockers, vehicle_blockers
    from fleet.models import Driver
    from orders.models import Shipment
    from tracking.models import VehicleLocationPing

    latest = VehicleLocationPing.objects.filter(vehicle=OuterRef('assigned_vehicle'), lat__isnull=False).order_by('-recorded_at')
    drivers = (
        Driver.objects.filter(organization=shipment.organization, assigned_vehicle__isnull=False)
        .exclude(status__in=['suspended', 'on_leave', 'off_duty'])
        .select_related('user', 'assigned_vehicle')
        .annotate(
            ping_lat=Subquery(latest.values('lat')[:1]),
            ping_lng=Subquery(latest.values('lng')[:1]),
            ping_at=Subquery(latest.values('recorded_at')[:1]),
        )
    )
    busy = set(
        Shipment.objects.filter(driver__in=drivers, status__in=ACTIVE_SHIPMENT_STATUSES)
        .exclude(pk=shipment.pk).values_list('driver_id', flat=True)
    )
    pickup = (float(shipment.pickup_lat), float(shipment.pickup_lng)) if shipment.pickup_lat is not None else None
    now = timezone.now()

    candidates, skipped = [], []
    for driver in drivers:
        vehicle = driver.assigned_vehicle
        name = driver.user.get_full_name() or driver.user.username
        reasons = driver_blockers(driver) + vehicle_blockers(vehicle)
        if driver.id in busy:
            reasons.append("already on an active shipment")
        if shipment.weight_kg and vehicle.capacity_kg and vehicle.capacity_kg < shipment.weight_kg:
            reasons.append(f"{vehicle.plate_number} carries {vehicle.capacity_kg:.0f} kg, load is {shipment.weight_kg:.0f} kg")
        if reasons:
            skipped.append({'driver_id': str(driver.id), 'driver_name': name, 'reasons': reasons})
            continue

        entry = {
            'driver_id': str(driver.id),
            'driver_name': name,
            'phone': driver.phone_number,
            'vehicle_id': str(vehicle.id),
            'vehicle_plate': vehicle.plate_number,
            'vehicle_type': vehicle.vehicle_type,
            'capacity_kg': float(vehicle.capacity_kg or 0),
            'rating': None,
            'last_seen': driver.ping_at.isoformat() if driver.ping_at else None,
            'position_stale': driver.ping_at is None or now - driver.ping_at > STALE_POSITION,
            'straight_km': None,
            'distance_km': None,
            'eta_minutes': None,
        }
        if pickup and driver.ping_lat is not None:
            entry['straight_km'] = round(planning.haversine_km(driver.ping_lat, driver.ping_lng, *pickup), 1)
            entry['_from'] = (float(driver.ping_lat), float(driver.ping_lng))
        candidates.append(entry)

    # Real road times for the closest few
    located = sorted((c for c in candidates if c['straight_km'] is not None), key=lambda c: c['straight_km'])
    for c in located[:ROAD_CHECK_LIMIT]:
        route = road_network.truck_route([c['_from'], pickup])
        if route:
            c['distance_km'], c['eta_minutes'] = route['km'], route['minutes']
        else:
            km = c['straight_km'] * planning.ROAD_FACTOR
            c['distance_km'], c['eta_minutes'] = round(km, 1), planning.estimate_minutes(km)

    _add_ratings(candidates)
    for c in candidates:
        c.pop('_from', None)

    def rank(c):
        # fresh position first, then quickest to the pickup, then the best rated
        return (c['position_stale'], c['eta_minutes'] if c['eta_minutes'] is not None else float('inf'),
                c['straight_km'] if c['straight_km'] is not None else float('inf'), -(c['rating'] or 0))

    candidates.sort(key=rank)
    return {'candidates': candidates[:limit], 'unavailable': skipped}


def _add_ratings(candidates):
    from django.db.models import Avg, Count
    from orders.models import Shipment

    ids = [c['driver_id'] for c in candidates]
    stats = {
        str(row['driver']): row
        for row in Shipment.objects.filter(driver_id__in=ids, rating__isnull=False)
        .values('driver').annotate(avg=Avg('rating'), n=Count('id'))
    }
    for c in candidates:
        row = stats.get(c['driver_id'])
        if row:
            c['rating'] = round(row['avg'], 1)
            c['ratings_count'] = row['n']
