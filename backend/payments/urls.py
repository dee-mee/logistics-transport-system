from django.urls import path

from .views import MpesaPayView, PaymentDetailView, ShipmentPaymentsView, mpesa_callback

urlpatterns = [
    path('mpesa/pay/', MpesaPayView.as_view(), name='mpesa-pay'),
    path('mpesa/callback/<str:token>/', mpesa_callback, name='mpesa-callback'),
    path('shipment/<uuid:shipment_id>/', ShipmentPaymentsView.as_view(), name='shipment-payments'),
    path('<uuid:pk>/', PaymentDetailView.as_view(), name='payment-detail'),
]
