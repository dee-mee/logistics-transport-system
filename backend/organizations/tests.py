"""API smoke tests: every read endpoint, for every role, with realistic data present,
must answer without a server error."""
from django.urls import get_resolver
from rest_framework.test import APITestCase

from dispatch import lifecycle
from factories import client_for, make_customer, make_driver, make_org, make_shipment, make_user, make_vehicle

SKIP = {
    # need query parameters / are POST-only
    'location-ping-history-for-shipment', 'location-ping-latest-for-shipment',
    'location-ping-report-location', 'status-event-report-driver-location', 'gps-alert-sos',
    'role-permission-set-organization-permissions', 'register', 'login', 'token_refresh', 'logout',
    'reset-password-validate', 'reset-password-confirm', 'reset-password-request', 'reset_password_confirm',
    'locked',
}


def list_endpoints():
    def walk(patterns, prefix=''):
        for p in patterns:
            if hasattr(p, 'url_patterns'):
                yield from walk(p.url_patterns, prefix + str(p.pattern))
            else:
                yield prefix + str(p.pattern), getattr(p, 'name', '')

    for path, name in walk(get_resolver().url_patterns):
        if not path.startswith('api/') or '<' in path or 'format' in path or name in SKIP:
            continue
        yield '/' + path.replace('^', '').replace('$', ''), name


class ApiSmokeTests(APITestCase):
    @classmethod
    def setUpTestData(cls):
        cls.org = make_org()
        vehicle = make_vehicle(cls.org)
        cls.driver = make_driver(cls.org, vehicle=vehicle)
        cls.customer_user = make_user(cls.org, 'customer')
        customer = make_customer(cls.org, user=cls.customer_user)
        shipment = make_shipment(cls.org, customer=customer)
        trip = lifecycle.assign_shipment(shipment, cls.driver, vehicle)
        lifecycle.start_trip(trip)
        make_shipment(cls.org)
        cls.users = {role: make_user(cls.org, role)
                     for role in ('owner', 'admin', 'manager', 'dispatcher', 'viewer')}
        cls.users['driver'] = cls.driver.user
        cls.users['customer'] = cls.customer_user

    def test_no_endpoint_errors_for_any_role(self):
        endpoints = list(list_endpoints())
        self.assertGreater(len(endpoints), 40)
        failures = []
        for role, user in self.users.items():
            client = client_for(user)
            client.raise_request_exception = False
            for url, name in endpoints:
                response = client.get(url)
                if response.status_code >= 500:
                    failures.append(f"{role} GET {url} -> {response.status_code}")
        self.assertEqual(failures, [], "\n" + "\n".join(failures))
