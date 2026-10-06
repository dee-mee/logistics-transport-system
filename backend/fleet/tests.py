from django.test import TestCase
from rest_framework import status
from rest_framework.test import APIClient

from accounts.models import User
from fleet.models import Driver, Vehicle
from organizations.models import Organization, OrganizationUser
from permissions.models import PermissionGroup, RolePermission


class DriverVehicleAssignmentTests(TestCase):
    def setUp(self):
        self.client = APIClient()

        self.organization = Organization.objects.create(
            name="Acme Logistics",
            email="ops@acme.test",
        )
        self.admin_user = User.objects.create_user(
            username="fleetadmin",
            password="testpass123",
            role="admin",
            current_organization=self.organization,
        )
        OrganizationUser.objects.create(
            organization=self.organization,
            user=self.admin_user,
            role=OrganizationUser.Role.ADMIN,
        )
        # Role permissions are seeded automatically when the organization is created
        self.assertTrue(RolePermission.objects.filter(
            organization=self.organization,
            role=OrganizationUser.Role.ADMIN,
            module=PermissionGroup.Module.VEHICLES,
            access_level=RolePermission.AccessLevel.FULL,
        ).exists())
        self.client.force_authenticate(self.admin_user)

        self.vehicle = Vehicle.objects.create(
            organization=self.organization,
            plate_number="KAA123A",
            vehicle_type=Vehicle.VehicleType.VAN,
            status=Vehicle.Status.AVAILABLE,
        )

        self.driver_one_user = User.objects.create_user(
            username="driver-one",
            password="testpass123",
            role="driver",
            current_organization=self.organization,
        )
        self.driver_two_user = User.objects.create_user(
            username="driver-two",
            password="testpass123",
            role="driver",
            current_organization=self.organization,
        )

        self.driver_one = Driver.objects.create(
            organization=self.organization,
            user=self.driver_one_user,
            license_number="LIC-001",
            license_type="commercial",
            license_expiry="2027-01-01",
            assigned_vehicle=self.vehicle,
            status=Driver.Status.AVAILABLE,
        )
        self.driver_two = Driver.objects.create(
            organization=self.organization,
            user=self.driver_two_user,
            license_number="LIC-002",
            license_type="commercial",
            license_expiry="2027-01-01",
            status=Driver.Status.AVAILABLE,
        )

    def test_assign_vehicle_action_rejects_duplicate_assignment(self):
        response = self.client.post(
            f"/api/fleet/drivers/{self.driver_two.id}/assign_vehicle/",
            {"vehicle_id": str(self.vehicle.id)},
            format="json",
        )

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.driver_two.refresh_from_db()
        self.assertIsNone(self.driver_two.assigned_vehicle)
        self.assertIn("already assigned", response.data["error"])


class FleetComplianceTests(TestCase):
    def test_blockers_and_daily_summary(self):
        from datetime import timedelta
        from django.utils import timezone
        from factories import make_driver, make_org, make_user, make_vehicle
        from fleet.compliance import driver_blockers, vehicle_blockers
        from fleet.tasks import check_fleet_compliance
        from notifications.models import Notification

        today = timezone.localdate()
        org = make_org()
        admin = make_user(org, 'admin')
        vehicle = make_vehicle(org, insurance_expiry=today - timedelta(days=1), next_service_due=today + timedelta(days=3))
        driver = make_driver(org, vehicle=vehicle, license_expiry=today + timedelta(days=10))

        self.assertEqual(driver_blockers(driver), [])
        self.assertIn('insurance expired', vehicle_blockers(vehicle)[0])

        check_fleet_compliance()
        note = Notification.objects.get(user=admin, channel='in_app', type='maintenance_due')
        self.assertIn('3 item(s)', note.title)
        self.assertIn('license expires', note.message)
        self.assertIn('insurance expired', note.message)
        self.assertIn('service due', note.message)


class CeleryScheduleTests(TestCase):
    def test_every_scheduled_task_is_registered(self):
        from django.conf import settings
        from config.celery import app
        app.loader.import_default_modules()
        for entry in settings.CELERY_BEAT_SCHEDULE.values():
            self.assertIn(entry['task'], app.tasks, entry['task'])
