import hmac
import json
import logging

from django.conf import settings
from django.views.decorators.csrf import csrf_exempt
from django.http import JsonResponse
from rest_framework import status
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from permissions.permissions import get_org_role
from . import mpesa, services
from .models import Payment

logger = logging.getLogger(__name__)
STAFF_WHO_COLLECT = ('owner', 'admin', 'dispatcher')


def _can_pay(user, shipment):
    if shipment.organization_id != user.current_organization_id:
        return False
    role = get_org_role(user)
    if role == 'customer':
        return shipment.customer.user_id == user.id
    return role in STAFF_WHO_COLLECT


class MpesaPayView(APIView):
    """POST {shipment_id, phone}: send the M-Pesa PIN prompt to that phone."""
    permission_classes = [IsAuthenticated]

    def post(self, request):
        from orders.models import Shipment

        shipment = Shipment.objects.select_related('customer').filter(id=request.data.get('shipment_id')).first()
        if shipment is None or not _can_pay(request.user, shipment):
            return Response({'error': 'Shipment not found'}, status=status.HTTP_404_NOT_FOUND)
        try:
            payment = services.request_payment(shipment, request.data.get('phone'), request.user)
        except services.PaymentError as e:
            return Response({'error': str(e)}, status=status.HTTP_400_BAD_REQUEST)
        return Response(services.serialize(payment), status=status.HTTP_201_CREATED)


class PaymentDetailView(APIView):
    """GET a payment's status. A payment pending for a while is checked with Safaricom."""
    permission_classes = [IsAuthenticated]

    def get(self, request, pk):
        payment = Payment.objects.select_related('shipment__customer').filter(pk=pk).first()
        if payment is None or not _can_pay(request.user, payment.shipment):
            return Response({'error': 'Payment not found'}, status=status.HTTP_404_NOT_FOUND)
        payment = services.refresh(payment)
        return Response(services.serialize(payment))


class ShipmentPaymentsView(APIView):
    """GET the payment attempts for one shipment."""
    permission_classes = [IsAuthenticated]

    def get(self, request, shipment_id):
        from orders.models import Shipment
        shipment = Shipment.objects.select_related('customer').filter(id=shipment_id).first()
        if shipment is None or not (_can_pay(request.user, shipment) or get_org_role(request.user) in ('manager', 'viewer')):
            return Response({'error': 'Shipment not found'}, status=status.HTTP_404_NOT_FOUND)
        return Response({
            'configured': mpesa.configured(),
            'payment_status': shipment.payment_status,
            'payments': [services.serialize(p) for p in shipment.payments.all()[:20]],
        })


@csrf_exempt
def mpesa_callback(request, token):
    """Safaricom calls this when the customer finishes (or abandons) the PIN prompt.

    The URL carries a secret token, so only Safaricom (who we gave it to) can reach it.
    Always answer "accepted": Safaricom retries otherwise, and settle() is idempotent.
    """
    expected = getattr(settings, 'MPESA_CALLBACK_TOKEN', '')
    if request.method != 'POST' or not expected or not hmac.compare_digest(token, expected):
        return JsonResponse({'ResultCode': 1, 'ResultDesc': 'Rejected'}, status=404)
    try:
        callback = json.loads(request.body)['Body']['stkCallback']
        services.settle(callback['CheckoutRequestID'], callback.get('ResultCode'), callback.get('ResultDesc'), callback)
    except (ValueError, KeyError, TypeError) as e:
        logger.warning("Unreadable M-Pesa callback: %s", e)
    return JsonResponse({'ResultCode': 0, 'ResultDesc': 'Accepted'})
