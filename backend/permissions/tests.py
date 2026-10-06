from rest_framework import status
from rest_framework.test import APIClient, APITestCase

from factories import (
    client_for, make_customer, make_driver, make_org, make_shipment, make_user, make_vehicle,
)
from organizations.models import OrganizationUser
from permissions.defaults import DEFAULT_ROLE_PERMISSIONS
from permissions.models import RolePermission


def results(response):
    return response.data['results'] if isinstance(response.data, dict) and 'results' in response.data else response.data


class RoleSeedingTests(APITestCase):
    def test_new_organization_gets_defaults_for_every_role(self):
        org = make_org()
        roles = set(RolePermission.objects.filter(organization=org).values_list('role', flat=True))
        self.assertEqual(roles, set(DEFAULT_ROLE_PERMISSIONS))

    def test_seeding_does_not_overwrite_customizations(self):
        from permissions.defaults import ensure_role_permissions
        org = make_org()
        RolePermission.objects.filter(organization=org, role='driver', module='fuel').update(access_level='none')
        self.assertEqual(ensure_role_permissions(org), 0)
        self.assertEqual(
            RolePermission.objects.get(organization=org, role='driver', module='fuel').access_level, 'none'
        )


class ModuleAccessTests(APITestCase):
    def setUp(self):
        self.org = make_org()
        self.admin = make_user(self.org, 'admin')
        self.owner = make_user(self.org, 'owner')
        self.dispatcher = make_user(self.org, 'dispatcher')
        self.manager = make_user(self.org, 'manager')
        self.customer_user = make_user(self.org, 'customer')

    def test_unauthenticated_requests_are_rejected(self):
        response = APIClient().get('/api/orders/shipments/')
        self.assertEqual(response.status_code, status.HTTP_401_UNAUTHORIZED)

    def test_owner_can_open_shipment_detail(self):
        shipment = make_shipment(self.org)
        response = client_for(self.owner).get(f'/api/orders/shipments/{shipment.id}/')
        self.assertEqual(response.status_code, status.HTTP_200_OK)

    def test_manager_is_read_only(self):
        customer = make_customer(self.org)
        response = client_for(self.manager).post('/api/orders/shipments/', {
            'customer': str(customer.id), 'pickup_address': 'A', 'dropoff_address': 'B',
        }, format='json')
        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)

    def test_customer_cannot_see_fleet(self):
        response = client_for(self.customer_user).get('/api/fleet/vehicles/')
        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)

    def test_dispatcher_can_create_shipment(self):
        customer = make_customer(self.org)
        response = client_for(self.dispatcher).post('/api/orders/shipments/', {
            'customer': str(customer.id), 'pickup_address': 'A', 'dropoff_address': 'B',
        }, format='json')
        self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)
        self.assertEqual(response.data['status'], 'pending')
        self.assertTrue(response.data['tracking_code'].startswith('SHP-'))


class TenantIsolationTests(APITestCase):
    def setUp(self):
        self.org_a, self.org_b = make_org(), make_org()
        self.admin_a = make_user(self.org_a, 'admin')
        self.shipment_b = make_shipment(self.org_b)
        self.vehicle_b = make_vehicle(self.org_b)

    def test_lists_only_include_own_organization(self):
        make_shipment(self.org_a)
        data = results(client_for(self.admin_a).get('/api/orders/shipments/'))
        self.assertEqual(len(data), 1)
        self.assertNotEqual(data[0]['id'], str(self.shipment_b.id))

    def test_other_tenants_objects_are_not_found(self):
        client = client_for(self.admin_a)
        self.assertEqual(client.get(f'/api/orders/shipments/{self.shipment_b.id}/').status_code, 404)
        self.assertEqual(client.get(f'/api/fleet/vehicles/{self.vehicle_b.id}/').status_code, 404)

    def test_cannot_create_shipment_for_another_tenants_customer(self):
        foreign_customer = make_customer(self.org_b)
        response = client_for(self.admin_a).post('/api/orders/shipments/', {
            'customer': str(foreign_customer.id), 'pickup_address': 'A', 'dropoff_address': 'B',
        }, format='json')
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)


class RoleScopedVisibilityTests(APITestCase):
    def setUp(self):
        self.org = make_org()
        self.driver = make_driver(self.org, vehicle=make_vehicle(self.org))
        self.other_driver = make_driver(self.org, vehicle=make_vehicle(self.org))
        self.customer_user = make_user(self.org, 'customer')
        self.my_customer = make_customer(self.org, user=self.customer_user)

        self.mine = make_shipment(self.org, customer=self.my_customer, driver=self.driver)
        self.not_mine = make_shipment(self.org, driver=self.other_driver)

    def test_driver_sees_only_own_shipments(self):
        data = results(client_for(self.driver.user).get('/api/orders/shipments/'))
        self.assertEqual([s['id'] for s in data], [str(self.mine.id)])

    def test_customer_sees_only_own_shipments(self):
        client = client_for(self.customer_user)
        data = results(client.get('/api/orders/shipments/'))
        self.assertEqual([s['id'] for s in data], [str(self.mine.id)])
        self.assertEqual(client.get(f'/api/orders/shipments/{self.not_mine.id}/').status_code, 404)


class UserManagementSecurityTests(APITestCase):
    def setUp(self):
        self.org = make_org()
        self.other_org = make_org()
        self.owner = make_user(self.org, 'owner')
        self.admin = make_user(self.org, 'admin')
        self.driver_user = make_user(self.org, 'driver')

    def test_non_admin_cannot_create_users(self):
        response = client_for(self.driver_user).post('/api/auth/users/', {
            'username': 'sneaky', 'password': 'pass12345', 'organization_role': 'admin',
        }, format='json')
        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)

    def test_user_cannot_promote_themselves_via_profile(self):
        client = client_for(self.driver_user)
        response = client.patch('/api/auth/profile/', {'organization_role': 'owner'}, format='json')
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        response = client.patch('/api/auth/profile/', {'role': 'admin'}, format='json')
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(
            OrganizationUser.objects.get(user=self.driver_user, organization=self.org).role, 'driver'
        )

    def test_user_cannot_join_another_organization(self):
        response = client_for(self.driver_user).patch('/api/auth/profile/', {
            'organization_id': str(self.other_org.id), 'organization_role': 'admin',
        }, format='json')
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertFalse(OrganizationUser.objects.filter(user=self.driver_user, organization=self.other_org).exists())

    def test_admin_cannot_add_users_to_foreign_organization(self):
        response = client_for(self.admin).post('/api/auth/users/', {
            'username': 'x1', 'password': 'pass12345',
            'organization_id': str(self.other_org.id), 'organization_role': 'viewer',
        }, format='json')
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)

    def test_admin_cannot_grant_owner(self):
        response = client_for(self.admin).post('/api/auth/users/', {
            'username': 'x2', 'password': 'pass12345', 'organization_role': 'owner',
        }, format='json')
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)

    def test_admin_creates_driver_with_profile_in_org(self):
        response = client_for(self.admin).post('/api/auth/users/', {
            'username': 'newdriver', 'password': 'pass12345', 'organization_role': 'driver',
        }, format='json')
        self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)
        from accounts.models import User
        user = User.objects.get(username='newdriver')
        self.assertEqual(user.role, 'driver')
        self.assertEqual(user.current_organization, self.org)
        self.assertEqual(user.driver_profile.organization, self.org)

    def test_password_update_is_hashed(self):
        client_for(self.owner).patch(f'/api/auth/users/{self.driver_user.id}/', {'password': 'newpass999'}, format='json')
        self.driver_user.refresh_from_db()
        self.assertTrue(self.driver_user.check_password('newpass999'))

    def test_public_registration_creates_own_organization(self):
        response = APIClient().post('/api/auth/register/', {
            'username': 'newbie', 'email': 'n@example.com', 'password': 'pass12345',
            'organization_id': str(self.org.id), 'organization_role': 'owner',
        }, format='json')
        self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)
        from accounts.models import User
        user = User.objects.get(username='newbie')
        self.assertNotEqual(user.current_organization, self.org)
        self.assertFalse(OrganizationUser.objects.filter(user=user, organization=self.org).exists())
        self.assertEqual(OrganizationUser.objects.get(user=user).role, 'owner')
