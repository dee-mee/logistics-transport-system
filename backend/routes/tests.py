from decimal import Decimal

from rest_framework import status
from rest_framework.test import APITestCase

from factories import client_for, make_driver, make_org, make_shipment, make_user, make_vehicle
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
