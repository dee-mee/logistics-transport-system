"""Fleet compliance rules: what makes a driver or vehicle unfit to be dispatched,
and what is coming due soon enough that someone should be reminded."""
from datetime import timedelta

from django.utils import timezone

EXPIRY_WARNING_DAYS = 30
SERVICE_WARNING_DAYS = 7


def driver_blockers(driver, on_date=None):
    """Reasons this driver cannot be dispatched right now (empty list means OK)."""
    on_date = on_date or timezone.localdate()
    reasons = []
    if driver.license_expiry and driver.license_expiry < on_date:
        reasons.append(f"driving license expired on {driver.license_expiry}")
    if driver.medical_exam_expiry and driver.medical_exam_expiry < on_date:
        reasons.append(f"medical certificate expired on {driver.medical_exam_expiry}")
    if driver.status in ('suspended', 'on_leave'):
        reasons.append(f"driver is {driver.get_status_display().lower()}")
    return reasons


def vehicle_blockers(vehicle, on_date=None):
    """Reasons this vehicle cannot be dispatched right now (empty list means OK)."""
    on_date = on_date or timezone.localdate()
    reasons = []
    if vehicle.status in ('maintenance', 'out_of_service', 'retired'):
        reasons.append(f"vehicle is {vehicle.get_status_display().lower()}")
    if vehicle.insurance_expiry and vehicle.insurance_expiry < on_date:
        reasons.append(f"insurance expired on {vehicle.insurance_expiry}")
    return reasons


def upcoming_issues(organization, on_date=None):
    """Everything in `organization` that has expired or will expire soon, as readable strings."""
    from .models import Driver, Vehicle

    on_date = on_date or timezone.localdate()
    expiry_horizon = on_date + timedelta(days=EXPIRY_WARNING_DAYS)
    service_horizon = on_date + timedelta(days=SERVICE_WARNING_DAYS)
    issues = []

    drivers = Driver.objects.filter(organization=organization).exclude(status='suspended').select_related('user')
    for d in drivers:
        name = d.user.get_full_name() or d.user.username
        if d.license_expiry and d.license_expiry <= expiry_horizon:
            verb = "expired" if d.license_expiry < on_date else "expires"
            issues.append(f"Driver {name}: license {verb} {d.license_expiry}")
        if d.medical_exam_expiry and d.medical_exam_expiry <= expiry_horizon:
            verb = "expired" if d.medical_exam_expiry < on_date else "expires"
            issues.append(f"Driver {name}: medical certificate {verb} {d.medical_exam_expiry}")

    vehicles = Vehicle.objects.filter(organization=organization).exclude(status='retired')
    for v in vehicles:
        if v.insurance_expiry and v.insurance_expiry <= expiry_horizon:
            verb = "expired" if v.insurance_expiry < on_date else "expires"
            issues.append(f"Vehicle {v.plate_number}: insurance {verb} {v.insurance_expiry}")
        if v.next_service_due and v.next_service_due <= service_horizon:
            verb = "overdue since" if v.next_service_due < on_date else "due"
            issues.append(f"Vehicle {v.plate_number}: service {verb} {v.next_service_due}")

    return issues
