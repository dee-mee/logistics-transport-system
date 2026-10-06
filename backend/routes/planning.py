"""Route geometry and stop-order optimization.

Distances are straight-line (haversine) estimates scaled by ROAD_FACTOR, since the
app has no road-network provider. Durations assume AVERAGE_SPEED_KMH plus each
stop's service time.
"""
import math
from decimal import Decimal

from django.db import transaction

ROAD_FACTOR = 1.3
AVERAGE_SPEED_KMH = 40
DEFAULT_SERVICE_MINUTES = 10


def haversine_km(lat1, lng1, lat2, lng2):
    lat1, lng1, lat2, lng2 = map(float, (lat1, lng1, lat2, lng2))
    r = 6371.0
    dlat = math.radians(lat2 - lat1)
    dlng = math.radians(lng2 - lng1)
    a = math.sin(dlat / 2) ** 2 + math.cos(math.radians(lat1)) * math.cos(math.radians(lat2)) * math.sin(dlng / 2) ** 2
    return 2 * r * math.asin(math.sqrt(a))


def leg_km(a, b):
    return haversine_km(a.lat, a.lng, b.lat, b.lng) * ROAD_FACTOR


def path_km(stops):
    return sum(leg_km(stops[i], stops[i + 1]) for i in range(len(stops) - 1))


def _nearest_neighbour(stops):
    remaining = list(stops[1:])
    ordered = [stops[0]]
    while remaining:
        nearest = min(remaining, key=lambda s: leg_km(ordered[-1], s))
        ordered.append(nearest)
        remaining.remove(nearest)
    return ordered


def _two_opt(stops):
    """Uncross legs until no swap shortens the path. The first stop stays fixed."""
    best = list(stops)
    improved = True
    while improved:
        improved = False
        for i in range(1, len(best) - 1):
            for j in range(i + 1, len(best)):
                candidate = best[:i] + best[i:j + 1][::-1] + best[j + 1:]
                if path_km(candidate) + 1e-9 < path_km(best):
                    best = candidate
                    improved = True
    return best


def _respects_pickup_before_delivery(stops):
    picked = set()
    for stop in stops:
        if stop.shipment_id is None:
            continue
        if stop.stop_type == 'pickup':
            picked.add(stop.shipment_id)
        elif stop.stop_type == 'delivery':
            has_pickup = any(s.shipment_id == stop.shipment_id and s.stop_type == 'pickup' for s in stops)
            if has_pickup and stop.shipment_id not in picked:
                return False
    return True


def optimize_order(stops):
    """Return (best_order, original_km, optimized_km). The first stop is treated as the
    depot. An order that would deliver a shipment before picking it up is rejected."""
    stops = list(stops)
    original = path_km(stops)
    if len(stops) < 3:
        return stops, original, original
    candidate = _two_opt(_nearest_neighbour(stops))
    if not _respects_pickup_before_delivery(candidate) or path_km(candidate) >= original:
        return stops, original, original
    return candidate, original, path_km(candidate)


@transaction.atomic
def recalculate(route):
    """Refresh per-leg distances/times and the route's totals from its current stop order."""
    from .models import RouteStop

    stops = list(RouteStop.objects.filter(route=route).order_by('sequence_number'))
    total_km = 0.0
    total_minutes = 0
    previous = None
    for stop in stops:
        if previous is None:
            stop.distance_from_previous_km = None
            stop.estimated_travel_time_minutes = None
        else:
            km = leg_km(previous, stop)
            minutes = round(km / AVERAGE_SPEED_KMH * 60)
            stop.distance_from_previous_km = Decimal(str(round(km, 2)))
            stop.estimated_travel_time_minutes = minutes
            total_km += km
            total_minutes += minutes
        total_minutes += stop.estimated_duration_minutes or DEFAULT_SERVICE_MINUTES
        stop.save(update_fields=['distance_from_previous_km', 'estimated_travel_time_minutes'])
        previous = stop

    route.total_distance_km = Decimal(str(round(total_km, 2))) if stops else None
    route.estimated_duration_minutes = total_minutes if stops else None
    route.save(update_fields=['total_distance_km', 'estimated_duration_minutes', 'updated_at'])
    return route


@transaction.atomic
def apply_order(route, ordered_stop_ids):
    """Renumber the route's stops in the given order (ids not listed keep their relative order at the end)."""
    from .models import RouteStop

    stops = {str(s.id): s for s in RouteStop.objects.filter(route=route)}
    ordered = [stops.pop(str(i)) for i in ordered_stop_ids if str(i) in stops]
    ordered += sorted(stops.values(), key=lambda s: s.sequence_number)
    # Two passes avoid clashing with any uniqueness on (route, sequence_number)
    for offset, stop in enumerate(ordered, start=10000):
        stop.sequence_number = offset
        stop.save(update_fields=['sequence_number'])
    for seq, stop in enumerate(ordered, start=1):
        stop.sequence_number = seq
        stop.save(update_fields=['sequence_number'])
    return recalculate(route)
