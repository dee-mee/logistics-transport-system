import json
from decimal import Decimal
from unittest.mock import patch

from django.test import override_settings
from rest_framework.test import APITestCase

from factories import client_for, make_org, make_user
from orders.models import Customer, Shipment
from payments import mpesa
from payments.models import Payment

MPESA = dict(MPESA_CONSUMER_KEY='k', MPESA_CONSUMER_SECRET='s', MPESA_SHORTCODE='174379', MPESA_PASSKEY='p',
             MPESA_CALLBACK_BASE_URL='https://api.test', MPESA_CALLBACK_TOKEN='secret-token-123')
ACCEPTED = {'MerchantRequestID': 'm-1', 'CheckoutRequestID': 'ws_CO_1', 'ResponseCode': '0', 'CustomerMessage': 'ok'}


def callback(code=0, amount=None, receipt='QAZ123XYZ', checkout='ws_CO_1'):
    stk = {'MerchantRequestID': 'm-1', 'CheckoutRequestID': checkout, 'ResultCode': code, 'ResultDesc': 'desc'}
    if code == 0:
        stk['CallbackMetadata'] = {'Item': [
            {'Name': 'Amount', 'Value': amount}, {'Name': 'MpesaReceiptNumber', 'Value': receipt},
            {'Name': 'PhoneNumber', 'Value': 254712345678},
        ]}
    return json.dumps({'Body': {'stkCallback': stk}})


class PhoneNumberTests(APITestCase):
    def test_kenyan_formats(self):
        for raw in ('0712345678', '+254 712 345 678', '254712345678', '712345678'):
            self.assertEqual(mpesa.normalize_phone(raw), '254712345678')
        self.assertEqual(mpesa.normalize_phone('0110123456'), '254110123456')
        for bad in ('12345', '0812345678', '', None):
            with self.assertRaises(ValueError):
                mpesa.normalize_phone(bad)


@override_settings(**MPESA)
class MpesaFlowTests(APITestCase):
    def setUp(self):
        self.org = make_org()
        self.customer_user = make_user(self.org, 'customer')
        customer = Customer.objects.create(organization=self.org, user=self.customer_user, contact_name='Jane', contact_phone='0712345678')
        self.shipment = Shipment.objects.create(organization=self.org, customer=customer, pickup_address='A', dropoff_address='B',
                                                price=Decimal('4639.40'))
        self.api = client_for(self.customer_user)

    @patch('payments.mpesa.stk_push', return_value=ACCEPTED)
    def pay(self, stk_push, phone='0712345678'):
        response = self.api.post('/api/payments/mpesa/pay/', {'shipment_id': str(self.shipment.id), 'phone': phone}, format='json')
        return response, stk_push

    def test_prompt_is_sent_for_the_rounded_up_price(self):
        response, stk_push = self.pay()
        self.assertEqual(response.status_code, 201, response.data)
        self.assertEqual(stk_push.call_args[0][:3], ('254712345678', 4640, self.shipment.tracking_code))
        self.shipment.refresh_from_db()
        self.assertEqual(self.shipment.payment_status, 'pending')

    def test_successful_callback_marks_shipment_paid(self):
        self.pay()
        r = self.client.post('/api/payments/mpesa/callback/secret-token-123/', callback(amount=4640), content_type='application/json')
        self.assertEqual(r.json(), {'ResultCode': 0, 'ResultDesc': 'Accepted'})
        payment = Payment.objects.get()
        self.assertEqual((payment.status, payment.mpesa_receipt), ('paid', 'QAZ123XYZ'))
        self.shipment.refresh_from_db()
        self.assertEqual(self.shipment.payment_status, 'paid')
        self.assertIsNotNone(self.shipment.paid_at)
        # Safaricom retries callbacks; a repeat changes nothing
        self.client.post('/api/payments/mpesa/callback/secret-token-123/', callback(code=1032), content_type='application/json')
        payment.refresh_from_db()
        self.assertEqual(payment.status, 'paid')

    @patch('notifications.push.in_background')
    def test_payment_is_announced_to_customer_and_dispatch(self, _push):
        from notifications.models import Notification
        dispatcher = make_user(self.org, 'dispatcher')
        self.pay()
        with self.captureOnCommitCallbacks(execute=True):
            self.client.post('/api/payments/mpesa/callback/secret-token-123/', callback(amount=4640), content_type='application/json')
        self.assertTrue(Notification.objects.filter(user=self.customer_user, title='Payment received').exists())
        self.assertTrue(Notification.objects.filter(user=dispatcher, title='Payment received', message__contains='QAZ123XYZ').exists())

    def test_cancelled_prompt_leaves_shipment_unpaid(self):
        self.pay()
        self.client.post('/api/payments/mpesa/callback/secret-token-123/', callback(code=1032), content_type='application/json')
        self.assertEqual(Payment.objects.get().status, 'cancelled')
        self.shipment.refresh_from_db()
        self.assertEqual(self.shipment.payment_status, 'unpaid')

    def test_underpayment_is_not_accepted(self):
        self.pay()
        self.client.post('/api/payments/mpesa/callback/secret-token-123/', callback(amount=10), content_type='application/json')
        self.assertEqual(Payment.objects.get().status, 'failed')

    def test_callback_needs_the_secret(self):
        self.pay()
        r = self.client.post('/api/payments/mpesa/callback/wrong/', callback(amount=4640), content_type='application/json')
        self.assertEqual(r.status_code, 404)
        self.assertEqual(Payment.objects.get().status, 'pending')

    def test_one_prompt_at_a_time_and_no_double_payment(self):
        self.pay()
        again, _ = self.pay()
        self.assertEqual(again.status_code, 400)
        self.assertIn('already waiting', again.data['error'])
        Payment.objects.update(status='paid')
        Shipment.objects.filter(pk=self.shipment.pk).update(payment_status='paid')
        paid, _ = self.pay()
        self.assertIn('already paid', paid.data['error'])

    def test_bad_phone_is_explained(self):
        response, stk_push = self.pay(phone='12345')
        self.assertEqual(response.status_code, 400)
        stk_push.assert_not_called()

    def test_other_customers_cannot_pay_or_see(self):
        stranger = make_user(self.org, 'customer')
        r = client_for(stranger).post('/api/payments/mpesa/pay/', {'shipment_id': str(self.shipment.id), 'phone': '0712345678'}, format='json')
        self.assertEqual(r.status_code, 404)

    def test_missing_callback_is_resolved_by_asking_safaricom(self):
        from datetime import timedelta
        from django.utils import timezone
        self.pay()
        payment = Payment.objects.get()
        Payment.objects.update(created_at=timezone.now() - timedelta(minutes=1))
        with patch('payments.mpesa.stk_query', return_value={'ResultCode': '0', 'ResultDesc': 'ok'}):
            r = self.api.get(f'/api/payments/{payment.id}/')
        self.assertEqual(r.data['status'], 'paid')


class NotConfiguredTests(APITestCase):
    def test_explains_payments_are_off(self):
        org = make_org()
        user = make_user(org, 'customer')
        customer = Customer.objects.create(organization=org, user=user, contact_name='J', contact_phone='0712345678')
        shipment = Shipment.objects.create(organization=org, customer=customer, pickup_address='A', dropoff_address='B', price=100)
        r = client_for(user).post('/api/payments/mpesa/pay/', {'shipment_id': str(shipment.id), 'phone': '0712345678'}, format='json')
        self.assertEqual(r.status_code, 400)
        self.assertIn('not set up', r.data['error'])
