"""Push notifications to browsers (Web Push) and the phone app (Firebase Cloud Messaging).

Both are optional and switch themselves on from settings:
  WEB_PUSH_VAPID_PUBLIC_KEY / WEB_PUSH_VAPID_PRIVATE_KEY   browsers (no third-party account)
  FIREBASE_CREDENTIALS_FILE                                Android/iOS app (Firebase project)
Devices that the push service reports as gone are deleted.
"""
import hashlib
import json
import logging
import threading

from django.conf import settings
from django.db import transaction

logger = logging.getLogger(__name__)

FCM_SCOPE = 'https://www.googleapis.com/auth/firebase.messaging'
_fcm_lock = threading.Lock()
_fcm_credentials = None


def token_hash(token):
    return hashlib.sha256(token.encode()).hexdigest()


def web_push_enabled():
    return bool(getattr(settings, 'WEB_PUSH_VAPID_PUBLIC_KEY', '') and getattr(settings, 'WEB_PUSH_VAPID_PRIVATE_KEY', ''))


def fcm_enabled():
    return bool(getattr(settings, 'FIREBASE_CREDENTIALS_FILE', ''))


def link_for(notification):
    """Where tapping the notification should take the user."""
    return {
        'GPSAlert': '/alerts',
        'Document': '/documents',
        'Trip': '/driver',
        'Shipment': '/shipments',
    }.get(notification.related_object_type or '', '/notifications')


def _send_web(device, payload):
    from pywebpush import WebPushException, webpush

    try:
        webpush(
            subscription_info=json.loads(device.token),
            data=json.dumps(payload),
            vapid_private_key=settings.WEB_PUSH_VAPID_PRIVATE_KEY,
            vapid_claims={'sub': settings.WEB_PUSH_CONTACT},
            ttl=payload.get('ttl', 3600),
            headers={'Urgency': 'high' if payload.get('urgent') else 'normal'},
            timeout=10,
        )
        return True
    except WebPushException as exc:
        status = getattr(exc.response, 'status_code', None)
        if status in (404, 410):  # the browser unsubscribed
            device.delete()
        else:
            logger.warning("Web push to device %s failed: %s", device.pk, exc)
    except (ValueError, TypeError) as exc:  # malformed subscription
        logger.warning("Bad web push subscription %s: %s", device.pk, exc)
        device.delete()
    return False


def _fcm_session():
    global _fcm_credentials
    from google.auth.transport.requests import AuthorizedSession
    from google.oauth2 import service_account

    with _fcm_lock:
        if _fcm_credentials is None:
            _fcm_credentials = service_account.Credentials.from_service_account_file(
                settings.FIREBASE_CREDENTIALS_FILE, scopes=[FCM_SCOPE])
    return AuthorizedSession(_fcm_credentials), _fcm_credentials.project_id


def _send_fcm(device, payload):
    session, project_id = _fcm_session()
    message = {
        'token': device.token,
        'notification': {'title': payload['title'], 'body': payload['body']},
        'data': {'url': payload['url'], 'type': payload.get('type', '')},
        'android': {
            'priority': 'HIGH' if payload.get('urgent') else 'NORMAL',
            'notification': {'channel_id': 'alerts' if payload.get('urgent') else 'default', 'sound': 'default'},
        },
        'apns': {'payload': {'aps': {'sound': 'default'}}},
    }
    response = session.post(
        f'https://fcm.googleapis.com/v1/projects/{project_id}/messages:send',
        json={'message': message}, timeout=10,
    )
    if response.ok:
        return True
    error = response.json().get('error', {}) if response.content else {}
    codes = {d.get('errorCode') for d in error.get('details', []) if isinstance(d, dict)}
    if response.status_code == 404 or 'UNREGISTERED' in codes:
        device.delete()  # app uninstalled or token rotated
    else:
        logger.warning("FCM push to device %s failed: %s %s", device.pk, response.status_code, error.get('message'))
    return False


def send_to_user(user_id, payload):
    """Send to every device the user has registered. Returns how many accepted it."""
    from .models import PushDevice

    sent = 0
    for device in PushDevice.objects.filter(user_id=user_id):
        try:
            if device.platform == PushDevice.Platform.WEB:
                ok = web_push_enabled() and _send_web(device, payload)
            else:
                ok = fcm_enabled() and _send_fcm(device, payload)
            sent += bool(ok)
        except Exception as exc:  # one bad device must not stop the rest
            logger.warning("Push to device %s failed: %s", device.pk, exc)
    return sent


def push_notification(notification):
    """Queue a push for an in-app notification once its transaction commits."""
    if not (web_push_enabled() or fcm_enabled()):
        return
    payload = {
        'title': notification.title,
        'body': notification.message[:240],
        'url': link_for(notification),
        'type': notification.type,
        'tag': str(notification.id),
        'urgent': notification.type == 'gps_alert',
    }
    user_id = notification.user_id

    # A background thread, not the Celery queue: an SOS push can't wait for a worker to be
    # running, and the request that raised it shouldn't wait on the push services either.
    transaction.on_commit(lambda: in_background(send_to_user, user_id, payload))


def in_background(fn, *args):
    threading.Thread(target=fn, args=args, daemon=True).start()
