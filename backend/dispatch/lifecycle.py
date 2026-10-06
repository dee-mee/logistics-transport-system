"""
Shipment / trip state machine.

Every status transition for shipments, trips, drivers and vehicles goes through
this module so the four stay consistent with each other. Each public function
runs in a single transaction and raises DispatchError (rendered as a 400 by the
views) when the transition isn't allowed.

    Shipment: pending/confirmed -> assigned -> in_transit -> delivered | failed
              (pending/confirmed/assigned -> cancelled)
    Trip:     planned/dispatched -> in_progress -> completed
              (planned/dispatched/in_progress -> cancelled)
    Driver / Vehicle: available <-> on_trip while a trip is in progress
"""
from datetime import timedelta

from django.db import transaction
from django.utils import timezone

from fleet.compliance import driver_blockers, vehicle_blockers
from fleet.models import Driver, Vehicle
from orders.models import Shipment
from tracking.models import ShipmentStatusEvent

from .models import Trip, TripStop

ACTIVE_SHIPMENT_STATUSES = (Shipment.Status.ASSIGNED, Shipment.Status.IN_TRANSIT)
OPEN_TRIP_STATUSES = (Trip.Status.PLANNED, Trip.Status.DISPATCHED, Trip.Status.IN_PROGRESS)
UNSTARTED_TRIP_STATUSES = (Trip.Status.PLANNED, Trip.Status.DISPATCHED)


class DispatchError(Exception):
    def __init__(self, message, **extra):
        super().__init__(message)
        self.message = message
        self.extra = extra

    def as_response_data(self):
        return {'error': self.message, **self.extra}


def record_event(shipment, status, description, lat=None, lng=None, note=''):
    return ShipmentStatusEvent.objects.create(
        shipment=shipment,
        status=status,
        location_description=description,
        lat=lat,
        lng=lng,
        note=note[:255],
    )


def _set_shipment_status(shipment, status, description, lat=None, lng=None, note=''):
    shipment.status = status
    shipment.save()
    record_event(shipment, status, description, lat, lng, note)


def _release(driver, vehicle, finished_trip):
    """Put the driver/vehicle back to available unless another trip still uses them.
    Statuses set by hand (maintenance, off duty, ...) are left alone."""
    if driver and driver.status == Driver.Status.ON_TRIP:
        busy = Trip.objects.filter(driver=driver, status=Trip.Status.IN_PROGRESS).exclude(pk=finished_trip.pk)
        if not busy.exists():
            driver.status = Driver.Status.AVAILABLE
            driver.save(update_fields=['status', 'updated_at'])
    if vehicle and vehicle.status == Vehicle.Status.ON_TRIP:
        busy = Trip.objects.filter(vehicle=vehicle, status=Trip.Status.IN_PROGRESS).exclude(pk=finished_trip.pk)
        if not busy.exists():
            vehicle.status = Vehicle.Status.AVAILABLE
            vehicle.save(update_fields=['status', 'updated_at'])


def _detach_from_unstarted_trips(shipment):
    """Remove a shipment from trips that haven't started; cancel trips left empty."""
    stops = TripStop.objects.filter(shipment=shipment, trip__status__in=UNSTARTED_TRIP_STATUSES)
    trips = {stop.trip for stop in stops.select_related('trip')}
    stops.delete()
    for trip in trips:
        if not trip.stops.exists():
            trip.status = Trip.Status.CANCELLED
            trip.save(update_fields=['status'])


def open_trip_for(shipment):
    return (
        Trip.objects.filter(stops__shipment=shipment, status__in=OPEN_TRIP_STATUSES)
        .order_by('-created_at')
        .first()
    )


@transaction.atomic
def assign_shipment(shipment, driver, vehicle=None, scheduled_start=None):
    """Assign a driver (and optionally a vehicle) and create the planned trip for it."""
    shipment = Shipment.objects.select_for_update().get(pk=shipment.pk)

    if shipment.status not in (Shipment.Status.PENDING, Shipment.Status.CONFIRMED, Shipment.Status.ASSIGNED):
        raise DispatchError(f"Cannot assign a shipment that is {shipment.get_status_display().lower()}")

    blockers = driver_blockers(driver)
    if blockers:
        raise DispatchError(f"Driver cannot be dispatched: {'; '.join(blockers)}", driver_status='blocked')
    if vehicle:
        blockers = vehicle_blockers(vehicle)
        if blockers:
            raise DispatchError(f"Vehicle cannot be dispatched: {'; '.join(blockers)}", vehicle_status='blocked')
        if vehicle.capacity_kg and shipment.weight_kg and shipment.weight_kg > vehicle.capacity_kg:
            raise DispatchError(
                f"Shipment weighs {shipment.weight_kg} kg but {vehicle.plate_number} carries at most {vehicle.capacity_kg} kg",
                vehicle_status='over_capacity',
            )

    busy = Shipment.objects.filter(driver=driver, status__in=ACTIVE_SHIPMENT_STATUSES).exclude(pk=shipment.pk)
    if busy.exists():
        codes = list(busy.values_list('tracking_code', flat=True))
        name = driver.user.get_full_name() or driver.user.username
        raise DispatchError(
            f"Driver {name} is already assigned to an active shipment",
            driver_status='busy', active_shipments=codes,
        )
    if vehicle:
        busy = Shipment.objects.filter(vehicle=vehicle, status__in=ACTIVE_SHIPMENT_STATUSES).exclude(pk=shipment.pk)
        if busy.exists():
            codes = list(busy.values_list('tracking_code', flat=True))
            raise DispatchError(
                f"Vehicle {vehicle.plate_number} is already assigned to an active shipment",
                vehicle_status='busy', active_shipments=codes,
            )

    # Re-assignment replaces any previous plan for this shipment
    _detach_from_unstarted_trips(shipment)

    shipment.driver = driver
    shipment.vehicle = vehicle
    _set_shipment_status(
        shipment, Shipment.Status.ASSIGNED, "Driver assigned",
        shipment.pickup_lat, shipment.pickup_lng,
    )

    trip = Trip.objects.create(
        organization=shipment.organization,
        driver=driver,
        vehicle=vehicle,
        status=Trip.Status.PLANNED,
        scheduled_start=scheduled_start or timezone.now() + timedelta(hours=1),
        notes=f"Trip for shipment {shipment.tracking_code}",
    )
    TripStop.objects.create(trip=trip, shipment=shipment, stop_type=TripStop.StopType.PICKUP, sequence=1)
    TripStop.objects.create(trip=trip, shipment=shipment, stop_type=TripStop.StopType.DROPOFF, sequence=2)
    return trip


@transaction.atomic
def start_trip(trip):
    trip = Trip.objects.select_for_update().get(pk=trip.pk)
    if trip.status not in UNSTARTED_TRIP_STATUSES:
        raise DispatchError(f"Trip is {trip.get_status_display().lower()}; only planned trips can be started")

    blockers = driver_blockers(trip.driver) + (vehicle_blockers(trip.vehicle) if trip.vehicle else [])
    if blockers:
        raise DispatchError(f"Trip cannot start: {'; '.join(blockers)}")

    trip.status = Trip.Status.IN_PROGRESS
    trip.actual_start = timezone.now()
    trip.save(update_fields=['status', 'actual_start'])

    trip.driver.status = Driver.Status.ON_TRIP
    trip.driver.save(update_fields=['status', 'updated_at'])
    if trip.vehicle:
        trip.vehicle.status = Vehicle.Status.ON_TRIP
        trip.vehicle.save(update_fields=['status', 'updated_at'])

    for shipment in trip.shipments.filter(status=Shipment.Status.ASSIGNED).distinct():
        _set_shipment_status(
            shipment, Shipment.Status.IN_TRANSIT, "Trip started",
            shipment.pickup_lat, shipment.pickup_lng,
        )
    return trip


@transaction.atomic
def complete_stop(stop, *, lat=None, lng=None, recipient_name='', signature='', photo=None,
                  notes='', failed=False, failure_reason=''):
    """Driver marks a pickup or dropoff as done. A dropoff records proof of delivery
    (or a failed-delivery reason). The trip completes itself once every stop is done."""
    stop = TripStop.objects.select_for_update().select_related('trip', 'shipment').get(pk=stop.pk)
    trip, shipment = stop.trip, stop.shipment

    if trip.status != Trip.Status.IN_PROGRESS:
        raise DispatchError("Start the trip before completing stops")
    if stop.completed_at:
        raise DispatchError("This stop is already completed")

    now = timezone.now()
    if stop.stop_type == TripStop.StopType.PICKUP:
        record_event(shipment, shipment.status, f"Picked up at {shipment.pickup_address}", lat, lng, notes)
    else:
        pickup_open = trip.stops.filter(
            shipment=shipment, stop_type=TripStop.StopType.PICKUP, completed_at__isnull=True
        ).exists()
        if pickup_open:
            raise DispatchError("Complete the pickup for this shipment first")
        if failed:
            if not failure_reason:
                raise DispatchError("A reason is required for a failed delivery")
            shipment.failure_reason = failure_reason
            shipment.delivery_notes = notes
            _set_shipment_status(shipment, Shipment.Status.FAILED, "Delivery failed", lat, lng, failure_reason)
        else:
            if not recipient_name:
                raise DispatchError("Recipient name is required as proof of delivery")
            shipment.recipient_name = recipient_name
            shipment.pod_signature = signature or ''
            if photo:
                shipment.pod_photo = photo
            shipment.delivery_notes = notes
            shipment.delivered_at = now
            _set_shipment_status(
                shipment, Shipment.Status.DELIVERED, f"Delivered to {recipient_name}",
                lat if lat is not None else shipment.dropoff_lat,
                lng if lng is not None else shipment.dropoff_lng,
                notes,
            )

    stop.completed_at = now
    stop.save(update_fields=['completed_at'])

    if not trip.stops.filter(completed_at__isnull=True).exists():
        _complete_trip(trip)
    return stop


def _complete_trip(trip):
    from .services import apply_trip_completion_stats

    now = timezone.now()
    trip.status = Trip.Status.COMPLETED
    trip.actual_end = now
    trip.save(update_fields=['status', 'actual_end'])

    # Anything still on the truck when the driver closes the trip counts as delivered,
    # matching how the "Finish trip" button has always behaved.
    for shipment in trip.shipments.filter(status=Shipment.Status.IN_TRANSIT).distinct():
        shipment.delivered_at = shipment.delivered_at or now
        _set_shipment_status(
            shipment, Shipment.Status.DELIVERED, "Trip completed",
            shipment.dropoff_lat, shipment.dropoff_lng,
        )
    trip.stops.filter(completed_at__isnull=True).update(completed_at=now)

    apply_trip_completion_stats(trip)
    _release(trip.driver, trip.vehicle, trip)


@transaction.atomic
def finish_trip(trip):
    trip = Trip.objects.select_for_update().get(pk=trip.pk)
    if trip.status != Trip.Status.IN_PROGRESS:
        raise DispatchError(f"Trip is {trip.get_status_display().lower()}; only in-progress trips can be finished")
    _complete_trip(trip)
    return trip


@transaction.atomic
def cancel_trip(trip, reason=''):
    """Cancel a trip. Shipments that hadn't been picked up go back to the pending queue."""
    trip = Trip.objects.select_for_update().get(pk=trip.pk)
    if trip.status not in OPEN_TRIP_STATUSES:
        raise DispatchError(f"Trip is already {trip.get_status_display().lower()}")

    was_running = trip.status == Trip.Status.IN_PROGRESS
    trip.status = Trip.Status.CANCELLED
    trip.actual_end = timezone.now() if was_running else trip.actual_end
    if reason:
        trip.notes = f"{trip.notes}\nCancelled: {reason}".strip()
    trip.save(update_fields=['status', 'actual_end', 'notes'])

    note = reason or "Trip cancelled"
    for shipment in trip.shipments.filter(status__in=ACTIVE_SHIPMENT_STATUSES).distinct():
        shipment.driver = None
        shipment.vehicle = None
        _set_shipment_status(shipment, Shipment.Status.PENDING, "Returned to dispatch queue", note=note)

    if was_running:
        _release(trip.driver, trip.vehicle, trip)
    return trip


@transaction.atomic
def start_shipment(shipment):
    """Start tracking a single assigned shipment by starting the trip planned for it."""
    shipment = Shipment.objects.select_for_update().get(pk=shipment.pk)
    if not shipment.driver_id:
        raise DispatchError("No driver assigned to this shipment")
    if shipment.status != Shipment.Status.ASSIGNED:
        raise DispatchError(
            f"Shipment must be assigned before starting tracking (current status: {shipment.status})"
        )

    trip = open_trip_for(shipment)
    if trip is None:
        # Shipments assigned before trips were planned automatically have no trip yet
        trip = Trip.objects.create(
            organization=shipment.organization,
            driver=shipment.driver,
            vehicle=shipment.vehicle,
            status=Trip.Status.PLANNED,
            scheduled_start=timezone.now(),
            notes=f"Trip for shipment {shipment.tracking_code}",
        )
        TripStop.objects.create(trip=trip, shipment=shipment, stop_type=TripStop.StopType.PICKUP, sequence=1)
        TripStop.objects.create(trip=trip, shipment=shipment, stop_type=TripStop.StopType.DROPOFF, sequence=2)

    if trip.status in UNSTARTED_TRIP_STATUSES:
        start_trip(trip)
    shipment.refresh_from_db()
    return shipment


@transaction.atomic
def cancel_shipment(shipment, reason=''):
    shipment = Shipment.objects.select_for_update().get(pk=shipment.pk)
    if shipment.status not in (Shipment.Status.PENDING, Shipment.Status.CONFIRMED, Shipment.Status.ASSIGNED):
        raise DispatchError(
            f"A shipment that is {shipment.get_status_display().lower()} can't be cancelled"
        )
    _detach_from_unstarted_trips(shipment)
    shipment.driver = None
    shipment.vehicle = None
    _set_shipment_status(shipment, Shipment.Status.CANCELLED, "Shipment cancelled", note=reason)
    return shipment


@transaction.atomic
def mark_delivered_manually(shipment, recipient_name=''):
    """A dispatcher sets status=delivered from the shipments page: close the shipment's
    dropoff stop and let the trip complete if that was the last stop."""
    shipment.delivered_at = shipment.delivered_at or timezone.now()
    if recipient_name:
        shipment.recipient_name = recipient_name
    shipment.save()
    record_event(shipment, Shipment.Status.DELIVERED, "Marked delivered by dispatch",
                 shipment.dropoff_lat, shipment.dropoff_lng)

    trip = open_trip_for(shipment)
    if trip is None:
        return
    trip.stops.filter(shipment=shipment, completed_at__isnull=True).update(completed_at=timezone.now())
    if trip.status == Trip.Status.IN_PROGRESS and not trip.stops.filter(completed_at__isnull=True).exists():
        _complete_trip(trip)
