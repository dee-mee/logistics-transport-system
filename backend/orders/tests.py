from decimal import Decimal

from rest_framework.test import APITestCase

from factories import client_for, make_driver, make_org, make_shipment, make_user, make_vehicle


class ShipmentEtaTests(APITestCase):
    def setUp(self):
        from django.core.cache import cache
        from orders.models import Shipment
        cache.clear()
        self.org = make_org()
        self.vehicle = make_vehicle(self.org)
        self.driver = make_driver(self.org, vehicle=self.vehicle)
        self.shipment = make_shipment(self.org, driver=self.driver, vehicle=self.vehicle,
                                      status=Shipment.Status.IN_TRANSIT)

    def ping(self, minutes_ago=0):
        from datetime import timedelta
        from django.utils import timezone
        from tracking.models import VehicleLocationPing
        ping = VehicleLocationPing.objects.create(
            organization=self.org, vehicle=self.vehicle, driver=self.driver,
            lat=Decimal('-1.145800'), lng=Decimal('36.960000'),  # Ruiru, on the way to Thika
        )
        VehicleLocationPing.objects.filter(pk=ping.pk).update(recorded_at=timezone.now() - timedelta(minutes=minutes_ago))

    def test_public_tracking_shows_eta_from_last_position(self):
        self.ping()
        data = self.client.get(f'/api/tracking/track/{self.shipment.tracking_code}/').data
        eta = data['eta']
        self.assertIsNotNone(eta)
        self.assertGreater(eta['remaining_km'], 10)
        self.assertGreater(eta['remaining_minutes'], 0)
        self.assertFalse(eta['stale'])

    def test_eta_counts_time_driven_since_last_report(self):
        from datetime import timedelta
        from django.utils import timezone
        from tracking.models import VehicleLocationPing
        self.ping()
        fresh = self.client.get(f'/api/tracking/track/{self.shipment.tracking_code}/').data['eta']
        # Same position, but reported 10 minutes ago: the truck has been driving since
        VehicleLocationPing.objects.update(recorded_at=timezone.now() - timedelta(minutes=10))
        older = self.client.get(f'/api/tracking/track/{self.shipment.tracking_code}/').data['eta']
        self.assertAlmostEqual(older['remaining_minutes'], fresh['remaining_minutes'] - 10, delta=1)

    def test_no_eta_before_departure_or_without_position(self):
        self.assertIsNone(self.client.get(f'/api/tracking/track/{self.shipment.tracking_code}/').data['eta'])

    def test_staff_get_eta_on_detail_not_list(self):
        self.ping()
        staff = client_for(make_user(self.org, 'dispatcher'))
        detail = staff.get(f'/api/orders/shipments/{self.shipment.id}/').data
        self.assertIsNotNone(detail['eta'])
        listing = staff.get('/api/orders/shipments/').data
        rows = listing['results'] if isinstance(listing, dict) else listing
        self.assertIsNone(rows[0]['eta'])
