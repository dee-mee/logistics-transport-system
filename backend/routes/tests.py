from decimal import Decimal
from unittest.mock import patch

from django.core.cache import cache
from django.test import override_settings

from rest_framework import status
from rest_framework.test import APITestCase

from factories import client_for, make_driver, make_org, make_shipment, make_user, make_vehicle
from routes import road_network
from routes.models import Route, RouteStop

# Depot in Nairobi CBD plus three drop points; listed in a deliberately zig-zag order
POINTS = [
    ("Depot", "-1.286389", "36.817223"),
    ("Thika", "-1.033300", "37.069300"),
    ("Westlands", "-1.268000", "36.811000"),
    ("Ruiru", "-1.145800", "36.960000"),
]


class RoutePlanningTests(APITestCase):
    def setUp(self):
        self.org = make_org()
        self.dispatcher = make_user(self.org, 'dispatcher')
        self.client = client_for(self.dispatcher)
        response = self.client.post('/api/routes/routes/', {'name': 'Thika run'}, format='json')
        self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)
        self.route_id = response.data['id']

    def add_points(self):
        for name, lat, lng in POINTS:
            response = self.client.post(f'/api/routes/routes/{self.route_id}/add_stop/', {
                'name': name, 'address': name, 'lat': lat, 'lng': lng,
            }, format='json')
            self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)

    def test_add_stop_numbers_stops_and_computes_distance(self):
        self.add_points()
        route = Route.objects.get(pk=self.route_id)
        self.assertEqual(list(route.stops.order_by('sequence_number').values_list('sequence_number', flat=True)), [1, 2, 3, 4])
        self.assertGreater(route.total_distance_km, Decimal('50'))
        self.assertIsNotNone(route.estimated_duration_minutes)

    def test_optimize_shortens_route_and_keeps_depot_first(self):
        self.add_points()
        before = Route.objects.get(pk=self.route_id).total_distance_km
        response = self.client.post(f'/api/routes/routes/{self.route_id}/optimize/', {'apply': True}, format='json')
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertGreater(Decimal(str(response.data['distance_savings_km'])), 0)

        route = Route.objects.get(pk=self.route_id)
        names = list(route.stops.order_by('sequence_number').values_list('name', flat=True))
        self.assertEqual(names, ['Depot', 'Westlands', 'Ruiru', 'Thika'])
        self.assertLess(route.total_distance_km, before)

    def test_optimize_needs_three_stops(self):
        response = self.client.post(f'/api/routes/routes/{self.route_id}/optimize/', {}, format='json')
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)

    def test_add_shipment_creates_pickup_and_delivery(self):
        shipment = make_shipment(self.org)
        response = self.client.post(f'/api/routes/routes/{self.route_id}/add_shipment/',
                                    {'shipment_id': str(shipment.id)}, format='json')
        self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)
        self.assertEqual([s['stop_type'] for s in response.data['stops']], ['pickup', 'delivery'])
        again = self.client.post(f'/api/routes/routes/{self.route_id}/add_shipment/',
                                 {'shipment_id': str(shipment.id)}, format='json')
        self.assertEqual(again.status_code, status.HTTP_400_BAD_REQUEST)

    def test_optimizer_never_delivers_before_pickup(self):
        self.client.post(f'/api/routes/routes/{self.route_id}/add_stop/', {
            'name': 'Depot', 'address': 'Depot', 'lat': POINTS[0][1], 'lng': POINTS[0][2], 'stop_type': 'warehouse',
        }, format='json')
        # Pickup far away, delivery next to the depot: the greedy order would deliver first
        shipment = make_shipment(self.org, pickup_lat=Decimal('-1.0333'), pickup_lng=Decimal('37.0693'),
                                 dropoff_lat=Decimal('-1.2680'), dropoff_lng=Decimal('36.8110'))
        self.client.post(f'/api/routes/routes/{self.route_id}/add_shipment/', {'shipment_id': str(shipment.id)}, format='json')
        self.client.post(f'/api/routes/routes/{self.route_id}/optimize/', {'apply': True}, format='json')
        types = list(RouteStop.objects.filter(route_id=self.route_id, shipment=shipment)
                     .order_by('sequence_number').values_list('stop_type', flat=True))
        self.assertLess(types.index('pickup'), types.index('delivery'))

    def test_remove_and_reorder(self):
        self.add_points()
        stops = list(RouteStop.objects.filter(route_id=self.route_id).order_by('sequence_number'))
        response = self.client.post(f'/api/routes/routes/{self.route_id}/reorder/',
                                    {'stop_ids': [str(s.id) for s in reversed(stops)]}, format='json')
        self.assertEqual(response.data['stops'][0]['name'], 'Ruiru')
        response = self.client.post(f'/api/routes/routes/{self.route_id}/remove_stop/',
                                    {'stop_id': str(stops[0].id)}, format='json')
        self.assertEqual([s['sequence_number'] for s in response.data['stops']], [1, 2, 3])

    def test_driver_cannot_edit_routes_but_can_start_own(self):
        vehicle = make_vehicle(self.org)
        driver = make_driver(self.org, vehicle=vehicle)
        drv = client_for(driver.user)
        response = drv.post(f'/api/routes/routes/{self.route_id}/add_stop/',
                            {'name': 'X', 'address': 'X', 'lat': '-1', 'lng': '36'}, format='json')
        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(drv.post(f'/api/routes/routes/{self.route_id}/optimize/').status_code, 403)

        self.client.post(f'/api/routes/routes/{self.route_id}/assign/',
                         {'driver_id': str(driver.id), 'vehicle_id': str(vehicle.id)}, format='json')
        response = drv.post(f'/api/routes/routes/{self.route_id}/start/')
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual(response.data['status'], 'in_progress')


def _encode(coords, precision=6):
    """Polyline-encode [[lat, lng], ...] the way Valhalla does (test helper)."""
    out, prev = [], [0, 0]
    for point in coords:
        for axis in (0, 1):
            value = round(point[axis] * 10 ** precision)
            delta, prev[axis] = value - prev[axis], value
            delta = ~(delta << 1) if delta < 0 else delta << 1
            while delta >= 0x20:
                out.append(chr((0x20 | (delta & 0x1F)) + 63))
                delta >>= 5
            out.append(chr(delta + 63))
    return ''.join(out)


def fake_valhalla(calls):
    """A stand-in routing server: each leg is a straight 10 km / 15 min hop."""
    def post(endpoint, body):
        calls.append((endpoint, body))
        locations = body.get('locations') or body.get('sources')
        if endpoint == 'route':
            return {'trip': {'legs': [
                {'summary': {'length': 10.0, 'time': 900},
                 'shape': _encode([[a['lat'], a['lon']], [b['lat'], b['lon']]])}
                for a, b in zip(locations, locations[1:])
            ]}}
        return {'sources_to_targets': [
            [{'distance': abs(a['lat'] - b['lat']) * 100 + abs(a['lon'] - b['lon']) * 100} for b in locations]
            for a in locations
        ]}
    return post


@override_settings(ROUTING_URL='http://routing.test')
class RoadNetworkTests(APITestCase):
    def setUp(self):
        cache.clear()
        self.calls = []
        patcher = patch.object(road_network, '_post', side_effect=fake_valhalla(self.calls))
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_route_excludes_restricted_roads_and_keeps_stops_off_motorways(self):
        result = road_network.truck_route([(-1.3192, 36.9278), (-1.2650, 36.8030)])
        self.assertEqual(result['km'], 10.0)
        self.assertEqual(result['minutes'], 15)
        self.assertEqual(result['shape'][0], [-1.3192, 36.9278])

        endpoint, body = self.calls[0]
        self.assertEqual(endpoint, 'route')
        self.assertEqual(body['costing'], 'truck')
        excluded = body['exclude_locations']
        self.assertGreater(len(excluded), 30)  # both carriageways of the Nairobi Expressway
        # Only motorway-class road is blocked, so Mombasa Road / Uhuru Highway stay usable
        self.assertTrue(all(e['search_filter'] == {'min_road_class': 'motorway', 'max_road_class': 'motorway'} for e in excluded))
        self.assertTrue(all(loc['search_filter'] == {'max_road_class': 'trunk'} for loc in body['locations']))

    def test_long_routes_are_split_into_chunks_that_join_up(self):
        points = [(-1.0 - i * 0.01, 36.8) for i in range(30)]
        result = road_network.truck_route(points)
        self.assertEqual(len(result['legs']), 29)
        self.assertEqual(len([c for c in self.calls if c[0] == 'route']), 2)
        self.assertEqual(self.calls[1][1]['locations'][0]['lat'], self.calls[0][1]['locations'][-1]['lat'])

    def test_results_are_cached(self):
        road_network.truck_route([(-1.3, 36.9), (-1.2, 36.8)])
        road_network.truck_route([(-1.3, 36.9), (-1.2, 36.8)])
        self.assertEqual(len(self.calls), 1)

    def test_route_planner_uses_road_distances(self):
        dispatcher = make_user(make_org(), 'dispatcher')
        api = client_for(dispatcher)
        route_id = api.post('/api/routes/routes/', {'name': 'Road run'}, format='json').data['id']
        for name, lat, lng in POINTS[:3]:
            api.post(f'/api/routes/routes/{route_id}/add_stop/', {'name': name, 'address': name, 'lat': lat, 'lng': lng}, format='json')
        route = Route.objects.get(pk=route_id)
        self.assertEqual(route.total_distance_km, Decimal('20.00'))  # two 10 km road legs
        legs = list(route.stops.order_by('sequence_number').values_list('estimated_travel_time_minutes', flat=True))
        self.assertEqual(legs, [None, 15, 15])

        geometry = api.get(f'/api/routes/routes/{route_id}/geometry/').data
        self.assertTrue(geometry['on_roads'])

    def test_road_route_endpoint(self):
        api = client_for(make_user(make_org(), 'dispatcher'))
        response = api.post('/api/routes/road-route/', {'points': [[-1.3, 36.9], [-1.2, 36.8]]}, format='json')
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertTrue(response.data['on_roads'])
        self.assertEqual(response.data['km'], 10.0)

        bad = api.post('/api/routes/road-route/', {'points': [[-1.3, 36.9]]}, format='json')
        self.assertEqual(bad.status_code, status.HTTP_400_BAD_REQUEST)
        junk = api.post('/api/routes/road-route/', {'points': 'nope'}, format='json')
        self.assertEqual(junk.status_code, status.HTTP_400_BAD_REQUEST)


class RoadNetworkFallbackTests(APITestCase):
    def test_without_routing_server_maps_fall_back_to_straight_lines(self):
        api = client_for(make_user(make_org(), 'dispatcher'))
        response = api.post('/api/routes/road-route/', {'points': [[-1.3, 36.9], [-1.2, 36.8]]}, format='json')
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertFalse(response.data['on_roads'])
        self.assertEqual(response.data['shape'], [[-1.3, 36.9], [-1.2, 36.8]])

    def test_road_route_needs_login(self):
        response = self.client.post('/api/routes/road-route/', {'points': [[-1.3, 36.9], [-1.2, 36.8]]}, format='json')
        self.assertIn(response.status_code, (status.HTTP_401_UNAUTHORIZED, status.HTTP_403_FORBIDDEN))
