from django.test import TestCase
from rest_framework.test import APITestCase

# Create your tests here.


class RevenueAccessTests(APITestCase):
    def setUp(self):
        from decimal import Decimal
        from django.utils import timezone
        from factories import make_org, make_shipment
        from orders.models import Shipment
        self.org = make_org()
        make_shipment(self.org, status=Shipment.Status.DELIVERED, price=Decimal('5000'), delivered_at=timezone.now(),
                      payment_status='paid', paid_at=timezone.now())
        make_shipment(self.org, status=Shipment.Status.DELIVERED, price=Decimal('3000'), delivered_at=timezone.now())
        make_shipment(self.org, status=Shipment.Status.IN_TRANSIT, price=Decimal('2000'))

    def test_owner_admin_manager_see_revenue(self):
        from factories import client_for, make_user
        for role in ('owner', 'admin', 'manager'):
            r = client_for(make_user(self.org, role)).get('/api/dashboard/revenue/')
            self.assertEqual(r.status_code, 200, role)
        data = r.data
        self.assertEqual(data['this_month']['billed'], 8000)
        self.assertEqual(data['this_month']['collected'], 5000)
        self.assertEqual(data['outstanding'], {'amount': 3000, 'shipments': 1})
        self.assertEqual(data['pipeline'], {'amount': 2000, 'shipments': 1})
        self.assertEqual(len(data['months']), 6)
        self.assertEqual(data['months'][-1]['billed'], 8000)

    def test_everyone_else_is_refused_and_sees_no_totals(self):
        from factories import client_for, make_driver, make_user
        users = [make_user(self.org, role) for role in ('dispatcher', 'viewer', 'customer')] + [make_driver(self.org).user]
        for user in users:
            api = client_for(user)
            self.assertEqual(api.get('/api/dashboard/revenue/').status_code, 403)
            stats = api.get('/api/dashboard/stats/')
            if stats.status_code == 200:
                self.assertNotIn('revenue', stats.data)
            metrics = api.get('/api/dashboard/metrics/')
            if metrics.status_code == 200:
                self.assertNotIn('total_revenue', metrics.data)
