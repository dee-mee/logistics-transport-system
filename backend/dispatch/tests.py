from datetime import timedelta
from decimal import Decimal

from django.utils import timezone
from rest_framework import status
from rest_framework.test import APITestCase

from dispatch.models import Trip, TripStop
from factories import client_for, make_driver, make_org, make_shipment, make_user, make_vehicle
from fleet.models import Driver, Vehicle
from orders.models import Shipment
from tracking.models import ShipmentStatusEvent, VehicleLocationPing


class DispatchFlowTests(APITestCase):
    def setUp(self):
        self.org = make_org()
        self.dispatcher = make_user(self.org, 'dispatcher')
        self.vehicle = make_vehicle(self.org)
        self.driver = make_driver(self.org, vehicle=self.vehicle)
        self.shipment = make_shipment(self.org)
        self.ops = client_for(self.dispatcher)
        self.drv = client_for(self.driver.user)

    def assign(self, shipment=None, driver=None, vehicle=None):
        shipment = shipment or self.shipment
        return self.ops.post(f'/api/orders/shipments/{shipment.id}/assign_driver/', {
            'driver_id': str((driver or self.driver).id),
            'vehicle_id': str((vehicle or self.vehicle).id),
        }, format='json')

    # --- assignment ---------------------------------------------------------

    def test_assign_creates_one_planned_trip_with_two_stops(self):
        response = self.assign()
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.shipment.refresh_from_db()
        self.assertEqual(self.shipment.status, Shipment.Status.ASSIGNED)
        trip = Trip.objects.get(stops__shipment=self.shipment, stops__stop_type='pickup')
        self.assertEqual(trip.status, Trip.Status.PLANNED)
        self.assertEqual(trip.organization, self.org)
        self.assertEqual(list(trip.stops.values_list('stop_type', flat=True)), ['pickup', 'dropoff'])

    def test_reassigning_replaces_the_planned_trip(self):
        self.assign()
        other_vehicle = make_vehicle(self.org)
        other_driver = make_driver(self.org, vehicle=other_vehicle)
        response = self.assign(driver=other_driver, vehicle=other_vehicle)
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        open_trips = Trip.objects.filter(stops__shipment=self.shipment).distinct()
        self.assertEqual(open_trips.count(), 1)
        self.assertEqual(open_trips.get().driver, other_driver)
        self.assertEqual(Trip.objects.filter(status=Trip.Status.CANCELLED).count(), 1)

    def test_busy_driver_is_rejected(self):
        self.assign()
        second = make_shipment(self.org)
        response = self.assign(shipment=second, vehicle=make_vehicle(self.org))
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data['driver_status'], 'busy')

    def test_expired_license_blocks_assignment(self):
        Driver.objects.filter(pk=self.driver.pk).update(license_expiry=timezone.localdate() - timedelta(days=1))
        response = self.assign()
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('license expired', response.data['error'])

    def test_vehicle_in_maintenance_blocks_assignment(self):
        Vehicle.objects.filter(pk=self.vehicle.pk).update(status=Vehicle.Status.MAINTENANCE)
        response = self.assign()
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('maintenance', response.data['error'])

    def test_overweight_shipment_is_rejected(self):
        Shipment.objects.filter(pk=self.shipment.pk).update(weight_kg=Decimal('9000'))
        response = self.assign()
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data['vehicle_status'], 'over_capacity')

    def test_driver_from_another_org_is_forbidden(self):
        foreign = make_driver(make_org())
        response = self.ops.post(f'/api/orders/shipments/{self.shipment.id}/assign_driver/', {
            'driver_id': str(foreign.id)}, format='json')
        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)

    # --- driving the trip ---------------------------------------------------

    def test_full_trip_with_proof_of_delivery(self):
        self.assign()
        trip = Trip.objects.get(stops__shipment=self.shipment, stops__stop_type='pickup')

        # Dispatcher can't start the driver's trip
        self.assertEqual(self.ops.post(f'/api/dispatch/trips/{trip.id}/start/').status_code, 403)

        response = self.drv.post(f'/api/dispatch/trips/{trip.id}/start/')
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.driver.refresh_from_db()
        self.vehicle.refresh_from_db()
        self.shipment.refresh_from_db()
        self.assertEqual(self.driver.status, Driver.Status.ON_TRIP)
        self.assertEqual(self.vehicle.status, Vehicle.Status.ON_TRIP)
        self.assertEqual(self.shipment.status, Shipment.Status.IN_TRANSIT)

        pickup = trip.stops.get(stop_type='pickup')
        dropoff = trip.stops.get(stop_type='dropoff')

        # Dropoff before pickup is refused
        response = self.drv.post(f'/api/dispatch/trips/{trip.id}/stops/{dropoff.id}/complete/',
                                 {'recipient_name': 'Jane'}, format='json')
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)

        response = self.drv.post(f'/api/dispatch/trips/{trip.id}/stops/{pickup.id}/complete/', {}, format='json')
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)

        # POD requires a recipient name
        response = self.drv.post(f'/api/dispatch/trips/{trip.id}/stops/{dropoff.id}/complete/', {}, format='json')
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)

        response = self.drv.post(f'/api/dispatch/trips/{trip.id}/stops/{dropoff.id}/complete/', {
            'recipient_name': 'Jane Mwangi', 'signature': 'data:image/png;base64,AAAA', 'notes': 'Left at reception',
        }, format='json')
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual(response.data['status'], 'completed')
        self.assertEqual(response.data['stops_completed'], 2)

        self.shipment.refresh_from_db()
        self.driver.refresh_from_db()
        self.vehicle.refresh_from_db()
        self.assertEqual(self.shipment.status, Shipment.Status.DELIVERED)
        self.assertEqual(self.shipment.recipient_name, 'Jane Mwangi')
        self.assertIsNotNone(self.shipment.delivered_at)
        self.assertEqual(self.driver.status, Driver.Status.AVAILABLE)
        self.assertEqual(self.vehicle.status, Vehicle.Status.AVAILABLE)
        self.assertEqual(self.driver.total_trips, 1)

        statuses = list(ShipmentStatusEvent.objects.filter(shipment=self.shipment)
                        .order_by('created_at').values_list('status', flat=True))
        self.assertEqual(statuses[0], 'assigned')
        self.assertEqual(statuses[-1], 'delivered')

    def test_failed_delivery_requires_reason(self):
        self.assign()
        trip = Trip.objects.get(stops__shipment=self.shipment, stops__stop_type='pickup')
        self.drv.post(f'/api/dispatch/trips/{trip.id}/start/')
        pickup, dropoff = trip.stops.get(stop_type='pickup'), trip.stops.get(stop_type='dropoff')
        self.drv.post(f'/api/dispatch/trips/{trip.id}/stops/{pickup.id}/complete/', {}, format='json')

        url = f'/api/dispatch/trips/{trip.id}/stops/{dropoff.id}/complete/'
        self.assertEqual(self.drv.post(url, {'failed': True}, format='json').status_code, 400)
        response = self.drv.post(url, {'failed': True, 'failure_reason': 'Recipient absent'}, format='json')
        self.assertEqual(response.status_code, 200, response.data)
        self.shipment.refresh_from_db()
        self.assertEqual(self.shipment.status, Shipment.Status.FAILED)
        self.assertEqual(self.shipment.failure_reason, 'Recipient absent')

    def test_start_tracking_reuses_the_planned_trip(self):
        self.assign()
        response = self.ops.post(f'/api/orders/shipments/{self.shipment.id}/start_tracking/')
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual(response.data['status'], 'in_transit')
        self.assertEqual(Trip.objects.filter(stops__shipment=self.shipment).distinct().count(), 1)
        self.vehicle.refresh_from_db()
        self.assertEqual(self.vehicle.status, Vehicle.Status.ON_TRIP)

    def test_finish_trip_delivers_remaining_and_counts_distance(self):
        self.assign()
        trip = Trip.objects.get(stops__shipment=self.shipment, stops__stop_type='pickup')
        self.drv.post(f'/api/dispatch/trips/{trip.id}/start/')
        for odo in (1000, 1042.5):
            self.drv.post('/api/tracking/location-pings/report_location/',
                          {'lat': -1.2, 'lng': 36.8, 'odometer_km': odo}, format='json')

        response = self.drv.post(f'/api/dispatch/trips/{trip.id}/finish/')
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.shipment.refresh_from_db()
        self.driver.refresh_from_db()
        self.vehicle.refresh_from_db()
        self.assertEqual(self.shipment.status, Shipment.Status.DELIVERED)
        self.assertEqual(self.driver.total_distance_km, Decimal('42.50'))
        self.assertEqual(self.vehicle.current_odometer, 1042)

    def test_cancel_trip_returns_shipments_to_queue(self):
        self.assign()
        trip = Trip.objects.get(stops__shipment=self.shipment, stops__stop_type='pickup')

        self.assertEqual(self.drv.post(f'/api/dispatch/trips/{trip.id}/cancel/').status_code, 403)

        response = self.ops.post(f'/api/dispatch/trips/{trip.id}/cancel/', {'reason': 'Truck broke down'}, format='json')
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.shipment.refresh_from_db()
        self.assertEqual(self.shipment.status, Shipment.Status.PENDING)
        self.assertIsNone(self.shipment.driver)
        # Driver is free for new work
        self.assertEqual(self.assign().status_code, status.HTTP_200_OK)

    def test_driver_only_sees_own_trips(self):
        self.assign()
        other = make_driver(self.org, vehicle=make_vehicle(self.org))
        second = make_shipment(self.org)
        self.assign(shipment=second, driver=other, vehicle=other.assigned_vehicle)

        data = self.drv.get('/api/dispatch/trips/').data
        trips = data['results'] if 'results' in data else data
        self.assertEqual(len(trips), 1)
        self.assertEqual(trips[0]['driver'], self.driver.id)


class ManualStatusChangeTests(APITestCase):
    def setUp(self):
        self.org = make_org()
        self.ops = client_for(make_user(self.org, 'dispatcher'))
        self.shipment = make_shipment(self.org)

    def patch(self, status_value, **extra):
        return self.ops.patch(f'/api/orders/shipments/{self.shipment.id}/',
                              {'status': status_value, **extra}, format='json')

    def test_cannot_jump_from_pending_to_delivered(self):
        response = self.patch('delivered')
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)

    def test_cannot_assign_by_status(self):
        response = self.patch('assigned')
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('Assign driver', str(response.data))

    def test_confirm_records_one_event_with_note(self):
        response = self.patch('confirmed', note='Customer paid deposit')
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        events = ShipmentStatusEvent.objects.filter(shipment=self.shipment, status='confirmed')
        self.assertEqual(events.count(), 1)
        self.assertEqual(events.get().location_description, 'Customer paid deposit')

    def test_cancel_assigned_shipment_cancels_empty_trip(self):
        driver = make_driver(self.org, vehicle=make_vehicle(self.org))
        self.ops.post(f'/api/orders/shipments/{self.shipment.id}/assign_driver/',
                      {'driver_id': str(driver.id)}, format='json')
        response = self.patch('cancelled', note='Customer withdrew')
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.shipment.refresh_from_db()
        self.assertEqual(self.shipment.status, Shipment.Status.CANCELLED)
        self.assertFalse(TripStop.objects.filter(shipment=self.shipment).exists())
        self.assertEqual(Trip.objects.get().status, Trip.Status.CANCELLED)

    def test_cannot_delete_active_shipment(self):
        admin = client_for(make_user(self.org, 'admin'))
        Shipment.objects.filter(pk=self.shipment.pk).update(status='in_transit')
        response = admin.delete(f'/api/orders/shipments/{self.shipment.id}/')
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        Shipment.objects.filter(pk=self.shipment.pk).update(status='cancelled')
        self.assertEqual(admin.delete(f'/api/orders/shipments/{self.shipment.id}/').status_code, 204)

    def test_dispatcher_cannot_delete(self):
        self.assertEqual(self.ops.delete(f'/api/orders/shipments/{self.shipment.id}/').status_code, 403)
