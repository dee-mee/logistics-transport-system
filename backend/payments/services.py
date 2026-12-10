"""Starting and settling M-Pesa payments for shipments."""
import logging
import math
from datetime import timedelta

from django.db import transaction
from django.utils import timezone

from . import mpesa
from .models import Payment

logger = logging.getLogger(__name__)

PROMPT_TIMEOUT = timedelta(minutes=2)  # how long a customer has to enter their PIN
QUERY_AFTER = timedelta(seconds=30)    # ask Safaricom ourselves if no callback by then

CANCELLED_CODES = {'1032'}            # customer pressed cancel
EXPIRED_CODES = {'1037', '1019'}      # phone unreachable / prompt timed out


class PaymentError(Exception):
    pass


def request_payment(shipment, phone, user):
    """Send an STK Push for the shipment's price. Returns the new Payment."""
    from orders.models import Shipment

    if not mpesa.configured():
        raise PaymentError('M-Pesa payments are not set up yet. Contact the transport company.')
    if not shipment.price or shipment.price <= 0:
        raise PaymentError('This shipment has no price to pay yet.')
    if shipment.payment_status == Shipment.PaymentStatus.PAID:
        raise PaymentError('This shipment is already paid.')
    if shipment.status in (Shipment.Status.CANCELLED,):
        raise PaymentError('This shipment was cancelled.')
    try:
        phone = mpesa.normalize_phone(phone)
    except ValueError as e:
        raise PaymentError(str(e))

    # One prompt at a time: a second one would just confuse the customer's phone
    recent = shipment.payments.filter(status=Payment.Status.PENDING, created_at__gte=timezone.now() - PROMPT_TIMEOUT).first()
    if recent:
        raise PaymentError('A payment request is already waiting on the phone. Enter your PIN, or try again in 2 minutes.')

    amount = math.ceil(shipment.price)
    payment = Payment.objects.create(
        organization=shipment.organization, shipment=shipment, requested_by=user, phone=phone, amount=amount,
    )
    try:
        response = mpesa.stk_push(phone, amount, shipment.tracking_code, 'Delivery')
    except (mpesa.MpesaError, Exception) as e:
        payment.status = Payment.Status.FAILED
        payment.result_desc = str(e)[:255]
        payment.completed_at = timezone.now()
        payment.save()
        logger.warning("STK push for %s failed: %s", shipment.tracking_code, e)
        raise PaymentError(f"M-Pesa didn't accept the request: {e}" if isinstance(e, mpesa.MpesaError)
                           else "Couldn't reach M-Pesa. Try again in a moment.")

    payment.merchant_request_id = response.get('MerchantRequestID', '')
    payment.checkout_request_id = response.get('CheckoutRequestID')
    payment.save(update_fields=['merchant_request_id', 'checkout_request_id'])
    Shipment.objects.filter(pk=shipment.pk).exclude(payment_status=Shipment.PaymentStatus.PAID) \
        .update(payment_status=Shipment.PaymentStatus.PENDING)
    return payment


def _metadata(callback):
    items = (callback.get('CallbackMetadata') or {}).get('Item') or []
    return {item.get('Name'): item.get('Value') for item in items if isinstance(item, dict)}


@transaction.atomic
def settle(checkout_request_id, result_code, result_desc, callback=None):
    """Record how an STK Push ended. Safe to call more than once for the same payment."""
    from orders.models import Shipment

    payment = (
        Payment.objects.select_for_update().select_related('shipment')
        .filter(checkout_request_id=checkout_request_id).first()
    )
    if payment is None:
        logger.warning("M-Pesa result for unknown checkout %s", checkout_request_id)
        return None
    if payment.status != Payment.Status.PENDING:
        return payment  # already settled (callback and query can both arrive)

    code = str(result_code)
    meta = _metadata(callback or {})
    payment.result_code = code
    payment.result_desc = (result_desc or '')[:255]
    payment.callback = callback
    payment.completed_at = timezone.now()

    if code == '0':
        paid = meta.get('Amount')
        if paid is not None and float(paid) < payment.amount:
            payment.status = Payment.Status.FAILED
            payment.result_desc = f"Paid {paid}, expected {payment.amount}"
        else:
            payment.status = Payment.Status.PAID
            payment.mpesa_receipt = str(meta.get('MpesaReceiptNumber', ''))[:20]
    elif code in CANCELLED_CODES:
        payment.status = Payment.Status.CANCELLED
    elif code in EXPIRED_CODES:
        payment.status = Payment.Status.EXPIRED
    else:
        payment.status = Payment.Status.FAILED
    payment.save()

    shipment = payment.shipment
    if payment.status == Payment.Status.PAID:
        shipment.payment_status = Shipment.PaymentStatus.PAID
        shipment.paid_at = payment.completed_at
        shipment.save(update_fields=['payment_status', 'paid_at', 'updated_at'])
    elif shipment.payment_status == Shipment.PaymentStatus.PENDING and not shipment.payments.filter(status=Payment.Status.PENDING).exists():
        shipment.payment_status = Shipment.PaymentStatus.UNPAID
        shipment.save(update_fields=['payment_status', 'updated_at'])

    transaction.on_commit(lambda: announce(payment))
    return payment


def refresh(payment):
    """For a payment still pending after a while, ask Safaricom how it went."""
    if payment.status != Payment.Status.PENDING or not payment.checkout_request_id:
        return payment
    age = timezone.now() - payment.created_at
    if age < QUERY_AFTER:
        return payment
    try:
        result = mpesa.stk_query(payment.checkout_request_id)
    except mpesa.MpesaError as e:
        if 'being processed' in str(e).lower():
            return payment
        logger.warning("STK query for %s failed: %s", payment.id, e)
        result = None
    except Exception as e:
        logger.warning("STK query for %s failed: %s", payment.id, e)
        result = None

    if result is not None and 'ResultCode' in result:
        return settle(payment.checkout_request_id, result['ResultCode'], result.get('ResultDesc'), callback=None) or payment
    if age > PROMPT_TIMEOUT * 3:
        return settle(payment.checkout_request_id, '1037', 'No response from M-Pesa') or payment
    return payment


def announce(payment):
    """Tell the payer's screen at once, and notify the customer and dispatch when paid."""
    from realtime import events, groups

    data = serialize(payment)
    if payment.requested_by_id:
        events.publish(groups.user(payment.requested_by_id), 'payment', data)
    events.publish(groups.org_fleet(payment.organization_id), 'payment', data)

    if payment.status == Payment.Status.PAID:
        from notifications.models import Notification
        from notifications.services import notify_organization
        shipment = payment.shipment
        text = f"KES {payment.amount:,} received for {shipment.tracking_code} (M-Pesa {payment.mpesa_receipt})."
        if shipment.customer_id and shipment.customer.user_id:
            customer = shipment.customer.user
            from notifications.push import push_notification
            push_notification(Notification.objects.create(
                user=customer, type=Notification.NotificationType.SUCCESS, title='Payment received',
                message=text, channel=Notification.Channel.IN_APP,
                related_object_type='Shipment', related_object_id=shipment.id,
            ))
        notify_organization(payment.organization, Notification.NotificationType.SUCCESS, 'Payment received', text,
                            related_object_type='Shipment', related_object_id=shipment.id)


def serialize(payment):
    return {
        'id': str(payment.id),
        'shipment': str(payment.shipment_id),
        'tracking_code': payment.shipment.tracking_code,
        'amount': payment.amount,
        'phone': f"{payment.phone[:6]}***{payment.phone[-3:]}",
        'status': payment.status,
        'status_display': payment.get_status_display(),
        'mpesa_receipt': payment.mpesa_receipt,
        'result_desc': payment.result_desc,
        'created_at': payment.created_at.isoformat(),
        'completed_at': payment.completed_at.isoformat() if payment.completed_at else None,
    }
