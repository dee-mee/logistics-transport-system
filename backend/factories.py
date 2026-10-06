"""Small object factories shared by the app test suites."""
from datetime import date, timedelta
from decimal import Decimal
from itertools import count

from django.contrib.auth import get_user_model
from rest_framework.test import APIClient

from fleet.models import Driver, Vehicle
from orders.models import Customer, Shipment
from organizations.models import Organization, OrganizationUser

User = get_user_model()
_seq = count(1)


def make_org(name=None):
    n = next(_seq)
    return Organization.objects.create(name=name or f"Org {n}", email=f"org{n}@example.com")


def make_user(org, role, username=None, **extra):
    n = next(_seq)
    user = User.objects.create_user(
        username=username or f"{role}{n}",
        email=f"{role}{n}@example.com",
        password="pass12345",
        role=role if role in dict(User.ROLE_CHOICES) else 'customer',
        current_organization=org,
        first_name=role.title(),
        last_name=str(n),
        **extra,
    )
    OrganizationUser.objects.create(organization=org, user=user, role=role)
    return user


def make_vehicle(org, **extra):
    n = next(_seq)
    fields = dict(organization=org, plate_number=f"KAA {n:03d}X", vehicle_type="truck", capacity_kg=Decimal("5000"))
    fields.update(extra)
    return Vehicle.objects.create(**fields)


def make_driver(org, vehicle=None, user=None, **extra):
    n = next(_seq)
    user = user or make_user(org, 'driver')
    fields = dict(
        organization=org, user=user, license_number=f"DL{n:06d}",
        license_expiry=date.today() + timedelta(days=365), assigned_vehicle=vehicle,
    )
    fields.update(extra)
    return Driver.objects.create(**fields)


def make_customer(org, user=None):
    return Customer.objects.create(
        organization=org, user=user, contact_name="Acme Buyer", contact_phone="+254700000000",
        company_name="Acme Ltd",
    )


def make_shipment(org, customer=None, **extra):
    fields = dict(
        organization=org,
        customer=customer or make_customer(org),
        pickup_address="Warehouse A, Nairobi",
        pickup_lat=Decimal("-1.292066"), pickup_lng=Decimal("36.821945"),
        dropoff_address="Shop B, Thika",
        dropoff_lat=Decimal("-1.033300"), dropoff_lng=Decimal("37.069300"),
        weight_kg=Decimal("100"),
    )
    fields.update(extra)
    return Shipment.objects.create(**fields)


def client_for(user):
    client = APIClient()
    client.force_authenticate(user)
    return client
