"""Real road routing for trucks, via a Valhalla server (settings.ROUTING_URL).

Valhalla's truck profile plans on the actual road network with truck speeds. On top of
that, roads that heavy goods vehicles may not use (restricted_roads.json, e.g. the Nairobi
Expressway) are excluded: only motorway-class road at the listed points is blocked, so the
ordinary roads that run alongside or underneath stay open.

Every function returns None when routing is switched off (ROUTING_URL empty, as in tests)
or the server can't be reached, and callers fall back to straight-line estimates.
"""
import hashlib
import json
import logging
import urllib.error
import urllib.request
from functools import lru_cache
from pathlib import Path

from django.conf import settings
from django.core.cache import cache

logger = logging.getLogger(__name__)

MAX_ROUTE_LOCATIONS = 20  # the public Valhalla server rejects longer requests
CACHE_SECONDS = 6 * 60 * 60
TIMEOUT_SECONDS = 15
USER_AGENT = "logistics-transport-system/1.0 (truck route planning)"
# Stops are places a truck pulls up at, never a motorway carriageway. Without this a stop
# beside the elevated expressway can snap onto it, and since that road is excluded, no
# route can start there.
STOP_FILTER = {'max_road_class': 'trunk'}


def _base_url():
    return (getattr(settings, 'ROUTING_URL', '') or '').rstrip('/')


@lru_cache(maxsize=1)
def restricted_locations():
    """Points on roads trucks may not use, in Valhalla's exclude_locations format."""
    data = json.loads((Path(__file__).with_name('restricted_roads.json')).read_text())
    locations = []
    for road in data['roads']:
        road_class = road.get('road_class', 'motorway')
        for points in road['directions'].values():
            for lat, lng in points:
                locations.append({
                    'lat': lat, 'lon': lng,
                    'search_filter': {'min_road_class': road_class, 'max_road_class': road_class},
                })
    return locations


def _post(endpoint, body):
    base = _base_url()
    if not base:
        return None
    request = urllib.request.Request(
        f"{base}/{endpoint}",
        data=json.dumps(body).encode(),
        headers={'Content-Type': 'application/json', 'User-Agent': USER_AGENT},
    )
    try:
        with urllib.request.urlopen(request, timeout=TIMEOUT_SECONDS) as response:
            return json.load(response)
    except urllib.error.HTTPError as exc:
        try:
            detail = json.load(exc).get('error')
        except Exception:
            detail = exc.reason
        logger.warning("Routing %s failed: %s", endpoint, detail)
    except Exception as exc:  # network down, timeout, bad JSON
        logger.warning("Routing %s unavailable: %s", endpoint, exc)
    return None


def decode_polyline(encoded, precision=6):
    factor = 10 ** precision
    coords, index, lat, lng = [], 0, 0, 0
    while index < len(encoded):
        for axis in (0, 1):
            result = shift = 0
            while True:
                byte = ord(encoded[index]) - 63
                index += 1
                result |= (byte & 0x1F) << shift
                shift += 5
                if byte < 0x20:
                    break
            delta = ~(result >> 1) if result & 1 else result >> 1
            if axis == 0:
                lat += delta
            else:
                lng += delta
        coords.append([round(lat / factor, 6), round(lng / factor, 6)])
    return coords


def _clean(points):
    return [(round(float(lat), 6), round(float(lng), 6)) for lat, lng in points]


def _cache_key(prefix, points):
    digest = hashlib.sha1(json.dumps(points).encode()).hexdigest()
    return f"roadnet:{prefix}:{digest}"


def _route_chunk(points):
    body = {
        'locations': [{'lat': lat, 'lon': lng, 'search_filter': STOP_FILTER} for lat, lng in points],
        'costing': 'truck',
        'exclude_locations': restricted_locations(),
        'units': 'kilometers',
    }
    data = _post('route', body)
    legs = (data or {}).get('trip', {}).get('legs')
    if not legs:
        return None
    return [
        {
            'km': leg['summary']['length'],
            'minutes': leg['summary']['time'] / 60,
            'shape': decode_polyline(leg['shape']),
            'steps': [
                {
                    'instruction': m.get('instruction', ''),
                    'type': m.get('type'),
                    'km': m.get('length', 0),
                    'street': (m.get('street_names') or [''])[0],
                    'at': m.get('begin_shape_index', 0),
                }
                for m in leg.get('maneuvers', [])
            ],
        }
        for leg in legs
    ]


def truck_route(points):
    """Road route through the given [(lat, lng), ...] in order.

    Returns {'km', 'minutes', 'legs': [{'km', 'minutes'}], 'shape': [[lat, lng], ...],
    'steps': [{'instruction', 'type', 'km', 'street', 'at'}]} with one leg per consecutive
    pair of points, or None. A step's 'at' is the index in 'shape' where the turn is.
    """
    points = _clean(points)
    if len(points) < 2 or not _base_url():
        return None
    key = _cache_key('route2', points)
    cached = cache.get(key)
    if cached is not None:
        return cached

    legs = []
    start = 0
    # Long routes go in overlapping chunks: each chunk starts where the last one ended.
    while start < len(points) - 1:
        chunk = points[start:start + MAX_ROUTE_LOCATIONS]
        chunk_legs = _route_chunk(chunk)
        if chunk_legs is None or len(chunk_legs) != len(chunk) - 1:
            return None
        legs.extend(chunk_legs)
        start += len(chunk) - 1

    shape, steps = [], []
    for leg in legs:
        offset = max(len(shape) - 1, 0)  # legs share their joining point
        steps.extend({**step, 'at': step['at'] + offset} for step in leg.get('steps', []))
        shape.extend(leg['shape'] if not shape else leg['shape'][1:])
    result = {
        'km': round(sum(leg['km'] for leg in legs), 2),
        'minutes': round(sum(leg['minutes'] for leg in legs)),
        'legs': [{'km': round(leg['km'], 2), 'minutes': round(leg['minutes'])} for leg in legs],
        'shape': shape,
        'steps': steps,
    }
    cache.set(key, result, CACHE_SECONDS)
    return result


def truck_matrix(points):
    """Road distance (km) between every pair of points, for choosing a stop order.

    Restricted roads are not excluded here (the matrix service rejects exclusions), so
    the figures are for ranking orders only; reported distances come from truck_route.
    The server refuses pairs more than 150 km apart, in which case this returns None.
    """
    points = _clean(points)
    if len(points) < 2 or not _base_url():
        return None
    key = _cache_key('matrix', points)
    cached = cache.get(key)
    if cached is not None:
        return cached

    locations = [{'lat': lat, 'lon': lng, 'search_filter': STOP_FILTER} for lat, lng in points]
    data = _post('sources_to_targets', {
        'sources': locations, 'targets': locations, 'costing': 'truck', 'units': 'kilometers',
    })
    rows = (data or {}).get('sources_to_targets')
    if not rows:
        return None
    matrix = [[cell.get('distance') for cell in row] for row in rows]
    if any(value is None for row in matrix for value in row):
        return None
    cache.set(key, matrix, CACHE_SECONDS)
    return matrix
