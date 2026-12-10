from decimal import Decimal

from rest_framework import status
from rest_framework.test import APIClient, APITestCase

from factories import client_for, make_driver, make_org, make_shipment, make_user, make_vehicle
from notifications.models import Notification
from orders.models import Shipment
from tracking.models import GPSAlert, VehicleLocationPing


class PublicTrackingTests(APITestCase):
    def setUp(self):
        self.org = make_org()
        self.shipment = make_shipment(self.org, price=Decimal('5000'), dropoff_contact_phone='+254711111111')

    def test_anyone_can_track_by_code_without_private_fields(self):
        response = APIClient().get(f'/api/tracking/track/{self.shipment.tracking_code.lower()}/')
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data['tracking_code'], self.shipment.tracking_code)
        for private in ('price', 'customer', 'driver', 'dropoff_contact_phone', 'pod_signature', 'notes'):
            self.assertNotIn(private, response.data)

    def test_bad_token_does_not_break_public_tracking(self):
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION='Bearer not-a-real-token')
        response = client.get(f'/api/tracking/track/{self.shipment.tracking_code}/')
        self.assertEqual(response.status_code, status.HTTP_200_OK)

    def test_unknown_code_is_404(self):
        self.assertEqual(APIClient().get('/api/tracking/track/SHP-NOPE/').status_code, 404)

    def test_in_transit_shipment_shows_vehicle_position(self):
        vehicle = make_vehicle(self.org)
        Shipment.objects.filter(pk=self.shipment.pk).update(status='in_transit', vehicle=vehicle)
        VehicleLocationPing.objects.create(organization=self.org, vehicle=vehicle, lat=Decimal('-1.1'), lng=Decimal('36.9'))
        response = APIClient().get(f'/api/tracking/track/{self.shipment.tracking_code}/')
        self.assertEqual(response.data['current_location']['lat'], Decimal('-1.100000'))


class LocationReportTests(APITestCase):
    def setUp(self):
        self.org = make_org()
        self.vehicle = make_vehicle(self.org)
        self.driver = make_driver(self.org, vehicle=self.vehicle)
        self.client = client_for(self.driver.user)

    def report(self, **data):
        return self.client.post('/api/tracking/location-pings/report_location/', data, format='json')

    def test_records_ping_with_movement_data(self):
        response = self.report(lat=-1.29, lng=36.82, speed_kmh=55, heading_deg=90, odometer_km=12000)
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        ping = VehicleLocationPing.objects.get()
        self.assertEqual(ping.speed_kmh, Decimal('55'))
        self.assertEqual(ping.vehicle, self.vehicle)
        self.vehicle.refresh_from_db()
        self.assertEqual(self.vehicle.current_odometer, 12000)

    def test_rejects_bad_coordinates(self):
        self.assertEqual(self.report(lat=123, lng=36).status_code, 400)
        self.assertEqual(self.report(lat='x', lng=36).status_code, 400)
        self.assertEqual(self.report(lat=-1, lng=36, speed_kmh=-5).status_code, 400)

    def test_live_map_shows_latest_position_per_vehicle(self):
        self.report(lat=-1.0, lng=36.0)
        self.report(lat=-1.5, lng=36.5)
        other = make_vehicle(self.org)
        VehicleLocationPing.objects.create(organization=self.org, vehicle=other, lat=Decimal('-2'), lng=Decimal('37'))

        dispatcher = client_for(make_user(self.org, 'dispatcher'))
        data = dispatcher.get('/api/tracking/location-pings/live_map/').data
        self.assertEqual(len(data), 2)
        mine = next(row for row in data if row['plate_number'] == self.vehicle.plate_number)
        self.assertEqual(mine['lat'], -1.5)


class AlertTests(APITestCase):
    def setUp(self):
        self.org = make_org()
        self.dispatcher = make_user(self.org, 'dispatcher')
        self.manager = make_user(self.org, 'manager')
        self.vehicle = make_vehicle(self.org)
        self.driver = make_driver(self.org, vehicle=self.vehicle)

    def test_sos_raises_urgent_alert_and_notifies_ops(self):
        response = client_for(self.driver.user).post('/api/tracking/alerts/sos/', {'lat': -1.3, 'lng': 36.8}, format='json')
        self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)
        alert = GPSAlert.objects.get()
        self.assertEqual(alert.alert_type, 'sos')
        self.assertEqual(alert.severity, 'urgent')
        self.assertEqual(alert.vehicle, self.vehicle)
        notified = set(Notification.objects.filter(type='gps_alert', channel='in_app').values_list('user_id', flat=True))
        self.assertIn(self.dispatcher.id, notified)
        self.assertIn(self.manager.id, notified)
        self.assertNotIn(self.driver.user_id, notified)

    def test_sos_location_is_visible_to_ops(self):
        client_for(self.driver.user).post('/api/tracking/alerts/sos/', {'lat': -1.3, 'lng': 36.8}, format='json')

        response = client_for(self.dispatcher).get('/api/notifications/')
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        rows = response.data.get('results', response.data)
        sos = next(n for n in rows if n['related_object_type'] == 'GPSAlert')
        self.assertEqual(sos['location']['lat'], -1.3)
        self.assertEqual(sos['location']['lng'], 36.8)
        self.assertEqual(sos['location']['alert_type'], 'sos')

        alerts = client_for(self.dispatcher).get('/api/dashboard/metrics/alerts/').data
        self.assertEqual(alerts[0]['entity_type'], 'sos')  # urgent SOS sorts to the top
        self.assertEqual((alerts[0]['lat'], alerts[0]['lng']), (-1.3, 36.8))

    def test_non_driver_cannot_sos(self):
        response = client_for(self.dispatcher).post('/api/tracking/alerts/sos/', {}, format='json')
        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)

    def test_creating_alert_with_vehicle_works(self):
        response = client_for(self.dispatcher).post('/api/tracking/alerts/', {
            'vehicle': str(self.vehicle.id), 'alert_type': 'breakdown', 'severity': 'high',
            'title': 'Flat tyre', 'description': 'Rear left',
        }, format='json')
        self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)

    def test_acknowledge_and_resolve(self):
        alert = GPSAlert.objects.create(organization=self.org, vehicle=self.vehicle, alert_type='delay', title='Late')
        client = client_for(self.dispatcher)
        self.assertEqual(client.post(f'/api/tracking/alerts/{alert.id}/acknowledge/').data['status'], 'acknowledged')
        response = client.post(f'/api/tracking/alerts/{alert.id}/resolve/', {'resolution_notes': 'Arrived'}, format='json')
        self.assertEqual(response.data['status'], 'resolved')


class SosMessageTests(APITestCase):
    def test_sos_sms_and_email_carry_a_map_link_but_in_app_does_not(self):
        from notifications.models import Notification
        org = make_org()
        dispatcher = make_user(org, 'dispatcher')
        driver = make_driver(org, vehicle=make_vehicle(org))
        client_for(driver.user).post('/api/tracking/alerts/sos/', {'lat': -1.3, 'lng': 36.8}, format='json')

        sent = {n.channel: n.message for n in Notification.objects.filter(user=dispatcher, type='gps_alert')}
        self.assertIn('google.com/maps', sent['sms'])
        self.assertIn('-1.3', sent['sms'])
        self.assertIn('google.com/maps', sent['email'])
        self.assertNotIn('google.com/maps', sent['in_app'])


class LegacyLocationReportTests(APITestCase):
    def test_location_without_shipment_is_actually_saved(self):
        org = make_org()
        driver = make_driver(org, vehicle=make_vehicle(org))
        response = client_for(driver.user).post(
            '/api/tracking/status-events/report_driver_location/', {'lat': -1.3, 'lng': 36.8}, format='json')
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertTrue(VehicleLocationPing.objects.filter(driver=driver, lat=Decimal('-1.300000')).exists())


class LocationAccuracyTests(APITestCase):
    def setUp(self):
        from factories import make_driver, make_org, make_vehicle
        self.org = make_org()
        self.driver = make_driver(self.org, vehicle=make_vehicle(self.org))

    def test_accuracy_is_stored_and_shown_on_the_live_map(self):
        from factories import client_for, make_user
        api = client_for(self.driver.user)
        r = api.post('/api/tracking/location-pings/report_location/', {'lat': -1.292117, 'lng': 36.821946, 'accuracy_m': 12.4}, format='json')
        self.assertEqual(r.status_code, 200, r.data)
        self.assertEqual(VehicleLocationPing.objects.get().accuracy_m, 12)
        live = client_for(make_user(self.org, 'dispatcher')).get('/api/tracking/location-pings/live_map/').data
        self.assertEqual(live[0]['accuracy_m'], 12)

    def test_sos_without_a_fix_uses_only_a_recent_position_and_says_so(self):
        from datetime import timedelta
        from django.utils import timezone
        from factories import client_for
        from tracking.models import GPSAlert
        ping = VehicleLocationPing.objects.create(organization=self.org, vehicle=self.driver.assigned_vehicle,
                                                  driver=self.driver, lat=-1.2841, lng=36.8155)
        VehicleLocationPing.objects.filter(pk=ping.pk).update(recorded_at=timezone.now() - timedelta(days=120))
        api = client_for(self.driver.user)
        api.post('/api/tracking/alerts/sos/', {}, format='json')
        old = GPSAlert.objects.get()
        self.assertIsNone(old.lat)  # a 4-month-old position must not be passed off as the SOS location
        self.assertIn('unavailable', old.address)

        GPSAlert.objects.all().delete()
        VehicleLocationPing.objects.filter(pk=ping.pk).update(recorded_at=timezone.now() - timedelta(minutes=10))
        api.post('/api/tracking/alerts/sos/', {}, format='json')
        recent = GPSAlert.objects.get()
        self.assertEqual(float(recent.lat), -1.2841)
        self.assertTrue(recent.address.startswith('Last known position'))
        self.assertIsNotNone(recent.location_at)

    def test_city_centre_lookups_are_marked_city_level(self):
        from factories import client_for
        api = client_for(self.driver.user)
        # what Brave on a laptop sends: Nairobi's official centre point, "accurate to 1 m"
        api.post('/api/tracking/location-pings/report_location/', {'lat': '-1.284100', 'lng': '36.815500', 'accuracy_m': 1}, format='json')
        self.assertEqual(VehicleLocationPing.objects.latest('recorded_at').accuracy_m, 20000)
        # a real GPS reading keeps its accuracy
        api.post('/api/tracking/location-pings/report_location/', {'lat': '-0.091702', 'lng': '34.767956', 'accuracy_m': 6}, format='json')
        self.assertEqual(VehicleLocationPing.objects.latest('recorded_at').accuracy_m, 6)

    def test_sos_with_a_fix_uses_it(self):
        from factories import client_for
        from tracking.models import GPSAlert
        client_for(self.driver.user).post('/api/tracking/alerts/sos/', {'lat': '-1.300213', 'lng': '36.800458', 'accuracy_m': 8}, format='json')
        alert = GPSAlert.objects.get()
        self.assertEqual((float(alert.lat), alert.accuracy_m), (-1.300213, 8))


class MyLastPositionTests(APITestCase):
    def test_driver_gets_only_their_own_last_position(self):
        org = make_org()
        me = make_driver(org, vehicle=make_vehicle(org))
        other = make_driver(org, vehicle=make_vehicle(org))
        url = '/api/tracking/location-pings/my_last/'
        self.assertIsNone(client_for(me.user).get(url).data['position'])
        VehicleLocationPing.objects.create(organization=org, vehicle=other.assigned_vehicle, driver=other,
                                           lat=Decimal('-1.100000'), lng=Decimal('36.900000'))
        VehicleLocationPing.objects.create(organization=org, vehicle=me.assigned_vehicle, driver=me,
                                           lat=Decimal('-4.050000'), lng=Decimal('39.660000'), heading_deg=Decimal('45'))
        pos = client_for(me.user).get(url).data['position']
        self.assertEqual((pos['lat'], pos['lng'], pos['heading']), (-4.05, 39.66, 45.0))


class AlertPrivacyTests(APITestCase):
    def test_customers_never_see_fleet_alerts_and_drivers_only_their_own(self):
        org = make_org()
        me = make_driver(org, vehicle=make_vehicle(org))
        other = make_driver(org, vehicle=make_vehicle(org))
        GPSAlert.objects.create(organization=org, vehicle=me.assigned_vehicle, driver=me, alert_type='sos', severity='urgent', title='SOS mine')
        GPSAlert.objects.create(organization=org, vehicle=other.assigned_vehicle, driver=other, alert_type='sos', severity='urgent', title='SOS other')
        url = '/api/tracking/alerts/'

        def titles(user):
            r = client_for(user).get(url)
            if r.status_code != 200:
                return r.status_code
            return sorted(a['title'] for a in r.data['results'])

        self.assertIn(titles(make_user(org, 'customer')), ([], 403))
        self.assertEqual(titles(me.user), ['SOS mine'])
        self.assertEqual(titles(make_user(org, 'dispatcher')), ['SOS mine', 'SOS other'])
