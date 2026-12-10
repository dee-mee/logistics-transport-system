from rest_framework.test import APITestCase
import json
from unittest.mock import MagicMock, patch

from django.test import TestCase, override_settings
from rest_framework import status

from factories import client_for, make_driver, make_org, make_user, make_vehicle
from notifications import push
from notifications.models import Notification, PushDevice

SUBSCRIPTION = {
    'endpoint': 'https://fcm.googleapis.com/fcm/send/abc123',
    'keys': {'p256dh': 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM', 'auth': 'tBHItJI5svbpez7KI4CCXg'},
}
PUSH_ON = dict(WEB_PUSH_VAPID_PUBLIC_KEY='pub', WEB_PUSH_VAPID_PRIVATE_KEY='priv', FIREBASE_CREDENTIALS_FILE='/creds.json')


def run_now(fn, *args):
    """Stand-in for push.in_background that sends synchronously."""
    return fn(*args)


class PushDeviceApiTests(TestCase):
    def setUp(self):
        self.user = make_user(make_org(), 'dispatcher')
        self.api = client_for(self.user)

    def test_register_browser_and_phone(self):
        r = self.api.post('/api/notifications/push/devices/', {'platform': 'web', 'token': SUBSCRIPTION}, format='json')
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        r = self.api.post('/api/notifications/push/devices/', {'platform': 'android', 'token': 'f' * 152}, format='json')
        self.assertEqual(r.status_code, status.HTTP_201_CREATED)
        self.assertEqual(PushDevice.objects.filter(user=self.user).count(), 2)

    def test_same_device_registers_once_and_follows_the_last_user(self):
        self.api.post('/api/notifications/push/devices/', {'platform': 'android', 'token': 'f' * 152}, format='json')
        other = make_user(make_org(), 'driver')
        r = client_for(other).post('/api/notifications/push/devices/', {'platform': 'android', 'token': 'f' * 152}, format='json')
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertEqual(PushDevice.objects.get().user, other)

    def test_rejects_junk(self):
        bad = self.api.post('/api/notifications/push/devices/', {'platform': 'web', 'token': 'not-a-subscription'}, format='json')
        self.assertEqual(bad.status_code, status.HTTP_400_BAD_REQUEST)
        bad = self.api.post('/api/notifications/push/devices/', {'platform': 'fax', 'token': 'x' * 20}, format='json')
        self.assertEqual(bad.status_code, status.HTTP_400_BAD_REQUEST)

    def test_unregister(self):
        self.api.post('/api/notifications/push/devices/', {'platform': 'android', 'token': 'f' * 152}, format='json')
        r = self.api.delete('/api/notifications/push/devices/', {'token': 'f' * 152}, format='json')
        self.assertEqual(r.status_code, status.HTTP_204_NO_CONTENT)
        self.assertFalse(PushDevice.objects.exists())

    def test_config_reports_what_is_switched_on(self):
        self.assertEqual(self.api.get('/api/notifications/push/devices/').data,
                         {'web_push_public_key': None, 'fcm_enabled': False})
        with override_settings(**PUSH_ON):
            self.assertEqual(self.api.get('/api/notifications/push/devices/').data['web_push_public_key'], 'pub')


@override_settings(**PUSH_ON)
@patch('notifications.push.in_background', side_effect=run_now)
class PushDeliveryTests(TestCase):
    def setUp(self):
        self.org = make_org()
        self.dispatcher = make_user(self.org, 'dispatcher')
        PushDevice.objects.create(user=self.dispatcher, platform='web', token=json.dumps(SUBSCRIPTION),
                                  token_hash=push.token_hash(json.dumps(SUBSCRIPTION)))
        PushDevice.objects.create(user=self.dispatcher, platform='android', token='a' * 152,
                                  token_hash=push.token_hash('a' * 152))

    @patch('notifications.push._send_fcm', return_value=True)
    @patch('notifications.push._send_web', return_value=True)
    def test_sos_is_pushed_to_every_device_as_urgent(self, send_web, send_fcm, _thread):
        driver = make_driver(self.org, vehicle=make_vehicle(self.org))
        with self.captureOnCommitCallbacks(execute=True):
            client_for(driver.user).post('/api/tracking/alerts/sos/', {'lat': -1.3, 'lng': 36.8}, format='json')
        payload = send_web.call_args[0][1]
        self.assertIn('SOS', payload['title'])
        self.assertTrue(payload['urgent'])
        self.assertEqual(payload['url'], '/alerts')
        send_fcm.assert_called_once()

    def test_browser_that_unsubscribed_is_forgotten(self, _thread):
        from pywebpush import WebPushException
        gone = WebPushException('gone', response=MagicMock(status_code=410))
        with patch('pywebpush.webpush', side_effect=gone), patch('notifications.push._send_fcm', return_value=True):
            sent = push.send_to_user(self.dispatcher.id, {'title': 't', 'body': 'b', 'url': '/'})
        self.assertEqual(sent, 1)  # the phone still got it
        self.assertFalse(PushDevice.objects.filter(platform='web').exists())

    def test_uninstalled_app_is_forgotten(self, _thread):
        response = MagicMock(ok=False, status_code=404, content=b'x')
        response.json.return_value = {'error': {'details': [{'errorCode': 'UNREGISTERED'}]}}
        session = MagicMock()
        session.post.return_value = response
        with patch('notifications.push._fcm_session', return_value=(session, 'proj')), \
                patch('notifications.push._send_web', return_value=True):
            push.send_to_user(self.dispatcher.id, {'title': 't', 'body': 'b', 'url': '/'})
        self.assertFalse(PushDevice.objects.filter(platform='android').exists())
        self.assertIn('/v1/projects/proj/messages:send', session.post.call_args[0][0])

    @patch('notifications.push._send_web')
    def test_email_and_sms_copies_are_not_pushed_again(self, send_web, _thread):
        from notifications.services import NotificationService
        with self.captureOnCommitCallbacks(execute=True):
            NotificationService.send_notification(self.dispatcher, Notification.NotificationType.GPS_ALERT, 'Hi', 'There')
        self.assertEqual(send_web.call_count, 1)


class BellShowsEachAlertOnceTests(APITestCase):
    def test_email_and_sms_copies_are_not_listed(self):
        from factories import client_for, make_org, make_user
        from notifications.models import Notification
        org = make_org()
        user = make_user(org, 'dispatcher')
        Notification.objects.filter(user=user).delete()  # the welcome message
        for channel in ('in_app', 'email', 'sms'):
            Notification.objects.create(user=user, type='info', title='SOS', message='x', channel=channel)
        api = client_for(user)
        rows = api.get('/api/notifications/').data
        rows = rows.get('results', rows) if isinstance(rows, dict) else rows
        self.assertEqual(len(rows), 1, [(r['title'], r.get('channel')) for r in rows])
        self.assertEqual(api.get('/api/notifications/unread_count/').data['unread_count'], 1)
        log = api.get('/api/notifications/?channel=email').data
        log = log.get('results', log) if isinstance(log, dict) else log
        self.assertEqual(len(log), 1)
