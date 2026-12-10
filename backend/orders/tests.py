from unittest.mock import patch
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


from datetime import date, timedelta  # noqa: E402

from orders.models import Customer, Shipment, ShipmentMessage  # noqa: E402
from tracking.models import VehicleLocationPing  # noqa: E402

NAIROBI_CBD = {'pickup_lat': -1.286389, 'pickup_lng': 36.817223}
THIKA = {'dropoff_lat': -1.0333, 'dropoff_lng': 37.0693}


class QuoteAndBookingTests(APITestCase):
    def setUp(self):
        self.org = make_org()
        self.customer_user = make_user(self.org, 'customer')
        self.customer = Customer.objects.create(organization=self.org, user=self.customer_user,
                                                contact_name='Jane', contact_phone='0712345678')
        self.dispatcher = make_user(self.org, 'dispatcher')

    def quote(self, user, **extra):
        return client_for(user).post('/api/orders/shipments/quote/',
                                     {**NAIROBI_CBD, **THIKA, 'weight_kg': 2000, **extra}, format='json')

    def test_quote_adds_up(self):
        q = self.quote(self.customer_user).data
        self.assertEqual(q['currency'], 'KES')
        self.assertGreater(q['distance_km'], 30)
        line_total = sum(line['amount'] for line in q['lines'])
        self.assertAlmostEqual(line_total, q['total'], delta=3)  # rounding per line
        self.assertAlmostEqual(q['vat'], q['subtotal'] * 0.16, delta=1)

    def test_heavier_and_faster_costs_more(self):
        base = self.quote(self.customer_user).data['total']
        self.assertGreater(self.quote(self.customer_user, weight_kg=10000).data['total'], base)
        self.assertGreater(self.quote(self.customer_user, priority='urgent').data['total'], base)

    def test_small_jobs_pay_the_minimum(self):
        q = self.quote(self.customer_user, dropoff_lat=-1.2870, dropoff_lng=36.8180, weight_kg=10).data
        self.assertTrue(any('Minimum' in line['label'] for line in q['lines']))

    def test_bad_input_is_explained(self):
        r = client_for(self.customer_user).post('/api/orders/shipments/quote/', {'weight_kg': 5}, format='json')
        self.assertEqual(r.status_code, 400)
        self.assertIn('pickup', r.data['error'])

    def test_customer_books_at_the_quoted_price_whatever_they_send(self):
        r = client_for(self.customer_user).post('/api/orders/shipments/book/', {
            **NAIROBI_CBD, **THIKA, 'pickup_address': 'CBD', 'dropoff_address': 'Thika',
            'weight_kg': 2000, 'price': 1,
        }, format='json')
        self.assertEqual(r.status_code, 201, r.data)
        shipment = Shipment.objects.get(id=r.data['id'])
        self.assertEqual(float(shipment.price), self.quote(self.customer_user).data['total'])
        self.assertEqual(shipment.customer, self.customer)
        self.assertIsNotNone(shipment.quote)
        self.assertEqual(shipment.payment_status, 'unpaid')

    def test_staff_must_name_the_customer(self):
        r = client_for(self.dispatcher).post('/api/orders/shipments/', {
            **NAIROBI_CBD, **THIKA, 'pickup_address': 'CBD', 'dropoff_address': 'Thika'}, format='json')
        self.assertEqual(r.status_code, 400)
        self.assertIn('customer', r.data)

    def test_staff_price_overrides_the_quote(self):
        r = client_for(self.dispatcher).post('/api/orders/shipments/', {
            **NAIROBI_CBD, **THIKA, 'pickup_address': 'CBD', 'dropoff_address': 'Thika',
            'customer': str(self.customer.id), 'price': 9999}, format='json')
        self.assertEqual(r.status_code, 201, r.data)
        self.assertEqual(float(r.data['price']), 9999)
        self.assertIsNotNone(r.data['quote'])

    def test_drivers_cannot_book(self):
        driver = make_driver(self.org)
        r = client_for(driver.user).post('/api/orders/shipments/book/', {**NAIROBI_CBD, **THIKA}, format='json')
        self.assertEqual(r.status_code, 403)

    def test_price_list_admin_only(self):
        admin = make_user(self.org, 'admin')
        self.assertEqual(client_for(self.customer_user).patch('/api/orders/price-list/', {'per_km': 1}, format='json').status_code, 403)
        r = client_for(admin).patch('/api/orders/price-list/', {'per_km': 150}, format='json')
        self.assertEqual(r.status_code, 200, r.data)
        self.assertEqual(float(r.data['per_km']), 150)
        bad = client_for(admin).patch('/api/orders/price-list/', {'urgent_multiplier': 0.5}, format='json')
        self.assertEqual(bad.status_code, 400)


class DriverSuggestionTests(APITestCase):
    def setUp(self):
        self.org = make_org()
        self.dispatcher = make_user(self.org, 'dispatcher')
        self.shipment = make_shipment(self.org, weight_kg=Decimal('3000'))

    def driver_at(self, lat, lng, **vehicle):
        vehicle = make_vehicle(self.org, **vehicle)
        driver = make_driver(self.org, vehicle=vehicle)
        VehicleLocationPing.objects.create(organization=self.org, vehicle=vehicle, driver=driver,
                                           lat=Decimal(str(lat)), lng=Decimal(str(lng)))
        return driver

    def suggest(self):
        r = client_for(self.dispatcher).get(f'/api/orders/shipments/{self.shipment.id}/suggest_drivers/')
        self.assertEqual(r.status_code, 200, r.data)
        return r.data

    def test_nearest_fit_driver_first(self):
        far = self.driver_at(-1.0333, 37.0693)    # Thika
        near = self.driver_at(-1.2900, 36.8250)   # next to the pickup
        data = self.suggest()
        order = [c['driver_id'] for c in data['candidates']]
        self.assertEqual(order[:2], [str(near.id), str(far.id)])
        self.assertIsNotNone(data['candidates'][0]['eta_minutes'])

    def test_unfit_drivers_are_left_out_with_reasons(self):
        small = self.driver_at(-1.29, 36.82, capacity_kg=Decimal('1000'))
        expired = self.driver_at(-1.29, 36.82)
        expired.license_expiry = date.today() - timedelta(days=1)
        expired.save()
        busy = self.driver_at(-1.29, 36.82)
        make_shipment(self.org, driver=busy, vehicle=busy.assigned_vehicle, status=Shipment.Status.IN_TRANSIT)

        data = self.suggest()
        self.assertEqual(data['candidates'], [])
        reasons = {u['driver_id']: ' '.join(u['reasons']) for u in data['unavailable']}
        self.assertIn('1000 kg', reasons[str(small.id)])
        self.assertIn('license expired', reasons[str(expired.id)])
        self.assertIn('active shipment', reasons[str(busy.id)])

    def test_not_for_customers(self):
        customer = make_user(self.org, 'customer')
        r = client_for(customer).get(f'/api/orders/shipments/{self.shipment.id}/suggest_drivers/')
        self.assertIn(r.status_code, (403, 404))


class RatingAndChatTests(APITestCase):
    def setUp(self):
        self.org = make_org()
        self.customer_user = make_user(self.org, 'customer')
        customer = Customer.objects.create(organization=self.org, user=self.customer_user, contact_name='Jane', contact_phone='0712345678')
        self.driver = make_driver(self.org, vehicle=make_vehicle(self.org))
        self.shipment = make_shipment(self.org, customer=customer, driver=self.driver,
                                      vehicle=self.driver.assigned_vehicle, status=Shipment.Status.IN_TRANSIT)
        self.dispatcher = make_user(self.org, 'dispatcher')

    def test_rate_only_after_delivery_and_once(self):
        url = f'/api/orders/shipments/{self.shipment.id}/rate/'
        self.assertEqual(client_for(self.customer_user).post(url, {'rating': 5}, format='json').status_code, 400)
        Shipment.objects.filter(pk=self.shipment.pk).update(status=Shipment.Status.DELIVERED)
        r = client_for(self.customer_user).post(url, {'rating': 4, 'comment': 'On time'}, format='json')
        self.assertEqual(r.status_code, 200, r.data)
        self.assertEqual(r.data['rating'], 4)
        self.assertEqual(client_for(self.customer_user).post(url, {'rating': 1}, format='json').status_code, 400)
        self.assertEqual(client_for(self.dispatcher).post(url, {'rating': 5}, format='json').status_code, 403)

    def test_chat_between_customer_driver_and_dispatch(self):
        from notifications.models import Notification
        url = f'/api/orders/shipments/{self.shipment.id}/messages/'
        r = client_for(self.customer_user).post(url, {'body': 'Please call when at the gate'}, format='json')
        self.assertEqual(r.status_code, 201, r.data)
        client_for(self.driver.user).post(url, {'body': 'Will do'}, format='json')
        client_for(self.dispatcher).post(url, {'body': 'Noted'}, format='json')

        thread = client_for(self.driver.user).get(url).data
        self.assertEqual([m['body'] for m in thread], ['Please call when at the gate', 'Will do', 'Noted'])
        self.assertTrue(thread[1]['mine'])
        # the driver was told about the customer's message; nobody is emailed about chat
        self.assertTrue(Notification.objects.filter(user=self.driver.user, title__contains=self.shipment.tracking_code).exists())
        self.assertFalse(Notification.objects.filter(title__startswith='Message about', channel='email').exists())

    @patch('notifications.push.in_background')
    def test_chat_runs_its_commit_hooks(self, _push):
        url = f'/api/orders/shipments/{self.shipment.id}/messages/'
        with self.captureOnCommitCallbacks(execute=True) as hooks:
            r = client_for(self.driver.user).post(url, {'body': 'At the gate'}, format='json')
        self.assertEqual(r.status_code, 201)
        self.assertTrue(hooks)

    def test_outsiders_cannot_read_the_chat(self):
        ShipmentMessage.objects.create(shipment=self.shipment, sender=self.customer_user, body='private')
        other_driver = make_driver(self.org)
        r = client_for(other_driver.user).get(f'/api/orders/shipments/{self.shipment.id}/messages/')
        self.assertEqual(r.status_code, 404)


class CustomerPhoneScreenTests(APITestCase):
    """The customer's phone screen: the truck appears once the driver starts the trip."""

    def setUp(self):
        from dispatch.models import Trip, TripStop
        self.org = make_org()
        self.customer_user = make_user(self.org, 'customer')
        customer = Customer.objects.create(organization=self.org, user=self.customer_user, contact_name='Jane', contact_phone='0712345678')
        self.driver = make_driver(self.org, vehicle=make_vehicle(self.org))
        self.shipment = make_shipment(
            self.org, customer=customer, driver=self.driver, vehicle=self.driver.assigned_vehicle,
            status=Shipment.Status.ASSIGNED, pickup_lat=Decimal('-1.300000'), pickup_lng=Decimal('36.800000'),
            dropoff_lat=Decimal('-1.100000'), dropoff_lng=Decimal('37.000000'),
        )
        self.trip = Trip.objects.create(organization=self.org, vehicle=self.driver.assigned_vehicle, driver=self.driver, status=Trip.Status.PLANNED)
        TripStop.objects.create(trip=self.trip, shipment=self.shipment, stop_type='pickup', sequence=1)
        VehicleLocationPing.objects.create(organization=self.org, vehicle=self.driver.assigned_vehicle, lat=Decimal('-1.250000'), lng=Decimal('36.850000'))

    def test_truck_hidden_until_trip_starts_then_heads_to_pickup(self):
        from dispatch.models import Trip
        from orders.eta import heading_to
        self.assertIsNone(heading_to(self.shipment))
        public = self.client.get(f'/api/tracking/track/{self.shipment.tracking_code}/').data
        self.assertIsNone(public['current_location'])

        Trip.objects.filter(pk=self.trip.pk).update(status=Trip.Status.IN_PROGRESS)
        self.assertEqual(heading_to(self.shipment), 'pickup')
        public = self.client.get(f'/api/tracking/track/{self.shipment.tracking_code}/').data
        self.assertIsNotNone(public['current_location'])
        self.assertEqual(public['eta']['heading_to'], 'pickup')

        Shipment.objects.filter(pk=self.shipment.pk).update(status=Shipment.Status.IN_TRANSIT)
        self.shipment.refresh_from_db()
        self.assertEqual(heading_to(self.shipment), 'dropoff')

    def test_customer_sees_only_what_identifies_the_driver(self):
        data = client_for(self.customer_user).get(f'/api/orders/shipments/{self.shipment.id}/').data['driver_details']
        self.assertEqual(set(data), {'user_first_name', 'user_name', 'user_phone', 'vehicle_plate', 'vehicle_type', 'rating'})
        self.assertEqual(data['vehicle_plate'], self.driver.assigned_vehicle.plate_number)
        staff = client_for(make_user(self.org, 'dispatcher')).get(f'/api/orders/shipments/{self.shipment.id}/').data['driver_details']
        self.assertIn('license_number', staff)

    def test_customer_sees_which_way_the_truck_faces(self):
        from dispatch.models import Trip
        Trip.objects.filter(pk=self.trip.pk).update(status=Trip.Status.IN_PROGRESS)
        VehicleLocationPing.objects.create(organization=self.org, vehicle=self.driver.assigned_vehicle,
                                           lat=Decimal('-1.251000'), lng=Decimal('36.851000'), heading_deg=Decimal('135.0'))
        public = self.client.get(f'/api/tracking/track/{self.shipment.tracking_code}/').data
        self.assertEqual(public['current_location']['heading'], 135.0)


class NearbyTrucksTests(APITestCase):
    def test_customers_see_free_recent_trucks_roughly_and_anonymously(self):
        from datetime import timedelta
        from django.utils import timezone
        org = make_org()
        customer_user = make_user(org, 'customer')
        free = make_vehicle(org)
        busy = make_vehicle(org)
        stale = make_vehicle(org)
        make_shipment(org, vehicle=busy, status=Shipment.Status.IN_TRANSIT)
        VehicleLocationPing.objects.create(organization=org, vehicle=free, lat=Decimal('-1.286412'), lng=Decimal('36.817234'), heading_deg=Decimal('92'))
        VehicleLocationPing.objects.create(organization=org, vehicle=busy, lat=Decimal('-1.300000'), lng=Decimal('36.800000'))
        old = VehicleLocationPing.objects.create(organization=org, vehicle=stale, lat=Decimal('-1.310000'), lng=Decimal('36.810000'))
        VehicleLocationPing.objects.filter(pk=old.pk).update(recorded_at=timezone.now() - timedelta(hours=2))

        trucks = client_for(customer_user).get('/api/orders/shipments/nearby_trucks/').data['trucks']
        self.assertEqual(trucks, [{'lat': -1.286, 'lng': 36.817, 'heading': 90}])
