from asgiref.sync import sync_to_async
from channels.testing import WebsocketCommunicator
from django.test import TransactionTestCase
from rest_framework_simplejwt.tokens import AccessToken

from config.asgi import application
from factories import client_for, make_driver, make_org, make_shipment, make_user, make_vehicle
from orders.models import Shipment

ORIGIN = (b'origin', b'http://localhost:5173')


def connect(path, user=None, origin=ORIGIN):
    if user is not None:
        path += f"?token={AccessToken.for_user(user)}"
    return WebsocketCommunicator(application, path, headers=[origin])


async def next_of(ws, event_type, timeout=2):
    """Skip unrelated events until one of the wanted type arrives."""
    while True:
        message = await ws.receive_json_from(timeout=timeout)
        if message['type'] == event_type:
            return message['data']


class LiveSocketTests(TransactionTestCase):
    def setUp(self):
        self.org = make_org()
        self.dispatcher = make_user(self.org, 'dispatcher')
        self.vehicle = make_vehicle(self.org)
        self.driver = make_driver(self.org, vehicle=self.vehicle)

    def report(self, user, **body):
        return client_for(user).post('/api/tracking/location-pings/report_location/',
                                     {'lat': -1.3, 'lng': 36.8, **body}, format='json')

    async def test_needs_a_valid_token(self):
        # The socket opens and is then closed with 4401, which tells the client to refresh its login
        for path in ('/ws/live/', '/ws/live/?token=garbage'):
            ws = WebsocketCommunicator(application, path, headers=[ORIGIN])
            await ws.connect()
            closed = await ws.receive_output(timeout=1)
            self.assertEqual(closed, {'type': 'websocket.close', 'code': 4401})

    async def test_unknown_origin_is_refused(self):
        ws = connect('/ws/live/', self.dispatcher, origin=(b'origin', b'https://evil.example'))
        connected, _ = await ws.connect()
        self.assertFalse(connected)

    async def test_dispatcher_sees_trucks_move_live(self):
        ws = connect('/ws/live/', self.dispatcher)
        connected, _ = await ws.connect()
        self.assertTrue(connected)
        hello = await next_of(ws, 'hello')
        self.assertTrue(hello['fleet'])

        response = await sync_to_async(self.report)(self.driver.user, speed_kmh=42)
        self.assertEqual(response.status_code, 200, response.data)
        data = await next_of(ws, 'vehicle.location')
        self.assertEqual(data['plate_number'], self.vehicle.plate_number)
        self.assertEqual((data['lat'], data['lng'], data['speed_kmh']), (-1.3, 36.8, 42.0))
        await ws.disconnect()

    async def test_drivers_do_not_get_the_fleet_feed(self):
        ws = connect('/ws/live/', self.driver.user)
        await ws.connect()
        hello = await next_of(ws, 'hello')
        self.assertFalse(hello['fleet'])
        other = await sync_to_async(make_driver)(self.org, vehicle=await sync_to_async(make_vehicle)(self.org))
        await sync_to_async(self.report)(other.user)
        self.assertTrue(await ws.receive_nothing(timeout=0.3))
        await ws.disconnect()

    async def test_sos_reaches_dispatch_instantly(self):
        ws = connect('/ws/live/', self.dispatcher)
        await ws.connect()
        await sync_to_async(lambda: client_for(self.driver.user).post(
            '/api/tracking/alerts/sos/', {'lat': -1.31, 'lng': 36.82}, format='json'))()
        seen = {}
        while not {'alert', 'notification'} <= seen.keys():  # they may arrive in either order
            message = await ws.receive_json_from(timeout=2)
            seen[message['type']] = message['data']
        self.assertEqual(seen['alert']['alert_type'], 'sos')
        self.assertEqual((seen['alert']['lat'], seen['alert']['lng']), (-1.31, 36.82))
        self.assertIn('SOS', seen['notification']['title'])
        await ws.disconnect()

    async def test_other_organizations_see_nothing(self):
        outsider = await sync_to_async(lambda: make_user(make_org(), 'dispatcher'))()
        ws = connect('/ws/live/', outsider)
        await ws.connect()
        await next_of(ws, 'hello')
        await sync_to_async(self.report)(self.driver.user)
        self.assertTrue(await ws.receive_nothing(timeout=0.3))
        await ws.disconnect()


class PublicTrackingSocketTests(TransactionTestCase):
    def setUp(self):
        self.org = make_org()
        self.vehicle = make_vehicle(self.org)
        self.driver = make_driver(self.org, vehicle=self.vehicle)
        self.shipment = make_shipment(self.org, driver=self.driver, vehicle=self.vehicle,
                                      status=Shipment.Status.IN_TRANSIT)

    async def test_customer_page_follows_the_truck(self):
        ws = connect(f'/ws/track/{self.shipment.tracking_code.lower()}/')
        connected, _ = await ws.connect()
        self.assertTrue(connected)
        await sync_to_async(lambda: client_for(self.driver.user).post(
            '/api/tracking/location-pings/report_location/', {'lat': -1.1458, 'lng': 36.96}, format='json'))()
        data = await next_of(ws, 'shipment.location')
        self.assertEqual(data['current_location']['lat'], -1.1458)
        self.assertGreater(data['eta']['remaining_km'], 0)
        self.assertNotIn('driver_name', data)  # public feed: no personal details
        await ws.disconnect()

    async def test_status_changes_are_pushed(self):
        ws = connect(f'/ws/track/{self.shipment.tracking_code}/')
        await ws.connect()

        def deliver():
            self.shipment.status = Shipment.Status.DELIVERED
            self.shipment.save()
        await sync_to_async(deliver)()
        data = await next_of(ws, 'shipment.status')
        self.assertEqual(data['status'], 'delivered')
        await ws.disconnect()

    async def test_unknown_code_is_refused(self):
        ws = connect('/ws/track/NOPE-0000/')
        await ws.connect()
        self.assertEqual(await ws.receive_output(timeout=1), {'type': 'websocket.close', 'code': 4404})
