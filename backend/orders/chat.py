"""Deliver shipment chat messages: live to open screens, and as a notification (which also
pushes to phones) to the customer or driver who isn't looking at the app."""
from django.db import transaction

from realtime import events, groups


def participants(shipment):
    """User ids of the customer and the driver (dispatch sees every chat through the fleet feed)."""
    ids = set()
    if shipment.customer_id and shipment.customer.user_id:
        ids.add(shipment.customer.user_id)
    if shipment.driver_id and shipment.driver.user_id:
        ids.add(shipment.driver.user_id)
    return ids


def message_sent(message):
    from notifications.models import Notification

    shipment = message.shipment
    sender_name = message.sender.get_full_name() or message.sender.username if message.sender else 'Someone'
    data = {
        'id': str(message.id),
        'shipment': str(shipment.id),
        'tracking_code': shipment.tracking_code,
        'sender_name': sender_name,
        'sender_role': message.sender_role,
        'body': message.body,
        'created_at': message.created_at.isoformat(),
    }

    def publish():
        for user_id in participants(shipment):
            events.publish(groups.user(user_id), 'shipment.message', data)
        if shipment.organization_id:
            events.publish(groups.org_fleet(shipment.organization_id), 'shipment.message', data)

    transaction.on_commit(publish)

    # In-app (and so pushed to phones), but never emailed or texted: chat is too chatty for that
    from notifications.push import push_notification
    for user_id in participants(shipment) - {message.sender_id}:
        notification = Notification.objects.create(
            user_id=user_id,
            type=Notification.NotificationType.INFO,
            title=f"Message about {shipment.tracking_code}",
            message=f"{sender_name}: {message.body[:200]}",
            channel=Notification.Channel.IN_APP,
            related_object_type='Shipment',
            related_object_id=shipment.id,
        )
        push_notification(notification)
