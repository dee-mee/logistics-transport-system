from django.contrib import admin

from .models import Payment


@admin.register(Payment)
class PaymentAdmin(admin.ModelAdmin):
    list_display = ('shipment', 'amount', 'phone', 'status', 'mpesa_receipt', 'created_at')
    list_filter = ('status',)
    search_fields = ('shipment__tracking_code', 'mpesa_receipt', 'phone', 'checkout_request_id')
    readonly_fields = [f.name for f in Payment._meta.fields]
