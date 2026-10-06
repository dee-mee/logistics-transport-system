from rest_framework import status
from rest_framework.test import APITestCase

from documents.models import Document
from factories import client_for, make_driver, make_org, make_user, make_vehicle


class DocumentAccessTests(APITestCase):
    def setUp(self):
        self.org = make_org()
        self.admin = make_user(self.org, 'admin')
        self.vehicle = make_vehicle(self.org)
        self.driver = make_driver(self.org, vehicle=self.vehicle)
        self.other_driver = make_driver(self.org)

        other_org = make_org()
        Document.objects.create(organization=other_org, entity_type='organization', entity_id=str(other_org.id),
                                document_type='contract', title='Foreign contract')
        Document.objects.create(organization=self.org, entity_type='user', entity_id=str(self.other_driver.user_id),
                                document_type='national_id', title='Colleague ID')
        self.mine = Document.objects.create(organization=self.org, entity_type='user', entity_id=str(self.driver.user_id),
                                            document_type='national_id', title='My ID')

    def titles(self, user):
        data = client_for(user).get('/api/documents/documents/').data
        rows = data['results'] if isinstance(data, dict) and 'results' in data else data
        return sorted(d['title'] for d in rows)

    def test_admin_sees_only_own_organization(self):
        self.assertEqual(self.titles(self.admin), ['Colleague ID', 'My ID'])

    def test_driver_sees_only_own_documents(self):
        self.assertEqual(self.titles(self.driver.user), ['My ID'])

    def test_driver_cannot_verify(self):
        response = client_for(self.driver.user).post(f'/api/documents/documents/{self.mine.id}/verify/',
                                                     {'is_verified': True}, format='json')
        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)

    def test_driver_cannot_upload_for_colleague(self):
        response = client_for(self.driver.user).post('/api/documents/documents/', {
            'entity_type': 'user', 'entity_id': str(self.other_driver.user_id),
            'document_type': 'passport', 'title': 'Not mine', 'expiry_date': '2030-01-01',
        }, format='json')
        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN, response.data)
