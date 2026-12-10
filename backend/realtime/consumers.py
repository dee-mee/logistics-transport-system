import json

from channels.db import database_sync_to_async
from channels.generic.websocket import AsyncWebsocketConsumer

from . import groups

STAFF_ROLES = ('owner', 'admin', 'manager', 'dispatcher', 'viewer')


class BroadcastMixin:
    async def broadcast(self, message):
        await self.send(text_data=json.dumps({'type': message['event'], 'data': message['data']}))

    async def join(self, *names):
        self.joined = list(names)
        for name in names:
            await self.channel_layer.group_add(name, self.channel_name)

    async def disconnect(self, code):
        for name in getattr(self, 'joined', []):
            await self.channel_layer.group_discard(name, self.channel_name)


class LiveConsumer(BroadcastMixin, AsyncWebsocketConsumer):
    """/ws/live/?token=<access token>

    Everyone gets their own notifications. Staff of an organization also get every
    vehicle position, alert and shipment status change in that organization.
    """

    async def connect(self):
        user = self.scope.get('user')
        if user is None or not user.is_authenticated:
            # Accept first: a close code sent during the handshake never reaches the browser,
            # and the client needs 4401 to know it should refresh its token and retry.
            await self.accept()
            await self.close(code=4401)
            return
        membership = await self.membership(user)
        names = [groups.user(user.id)]
        if membership and membership[1] in STAFF_ROLES:
            names.append(groups.org_fleet(membership[0]))
        await self.join(*names)
        await self.accept()
        await self.send(text_data=json.dumps({'type': 'hello', 'data': {'fleet': len(names) > 1}}))

    @database_sync_to_async
    def membership(self, user):
        from organizations.models import OrganizationUser

        if not user.current_organization_id:
            return None
        return (
            OrganizationUser.objects.filter(organization_id=user.current_organization_id, user=user, is_active=True)
            .values_list('organization_id', 'role').first()
        )

    async def receive(self, text_data=None, bytes_data=None):
        if text_data == 'ping':  # keep-alive from the client
            await self.send(text_data='pong')


class TrackingConsumer(BroadcastMixin, AsyncWebsocketConsumer):
    """/ws/track/<tracking code>/ : public, like the tracking page itself.

    Only the fields the public tracking page already shows are ever sent here.
    """

    async def connect(self):
        code = self.scope['url_route']['kwargs']['code'].strip().upper()
        if not await self.exists(code):
            await self.accept()  # so the 4404 reaches the client and it stops retrying
            await self.close(code=4404)
            return
        await self.join(groups.tracking(code))
        await self.accept()

    @database_sync_to_async
    def exists(self, code):
        from orders.models import Shipment
        return Shipment.objects.filter(tracking_code=code).exists()

    async def receive(self, text_data=None, bytes_data=None):
        if text_data == 'ping':
            await self.send(text_data='pong')
