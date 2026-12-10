import uuid

from django.conf import settings
from django.db import models


class Payment(models.Model):
    """One M-Pesa STK Push (the "enter your PIN" prompt) for a shipment."""

    class Status(models.TextChoices):
        PENDING = "pending", "Waiting for the customer"
        PAID = "paid", "Paid"
        FAILED = "failed", "Failed"
        CANCELLED = "cancelled", "Cancelled by customer"
        EXPIRED = "expired", "No response"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    organization = models.ForeignKey('organizations.Organization', on_delete=models.CASCADE, related_name='payments')
    shipment = models.ForeignKey('orders.Shipment', on_delete=models.PROTECT, related_name='payments')
    requested_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, related_name='payments')
    phone = models.CharField(max_length=15, help_text="2547XXXXXXXX")
    amount = models.PositiveIntegerField(help_text="Whole shillings (M-Pesa has no cents)")
    status = models.CharField(max_length=10, choices=Status.choices, default=Status.PENDING)

    merchant_request_id = models.CharField(max_length=64, blank=True)
    checkout_request_id = models.CharField(max_length=64, unique=True, null=True, blank=True)
    mpesa_receipt = models.CharField(max_length=20, blank=True)
    result_code = models.CharField(max_length=10, blank=True)
    result_desc = models.CharField(max_length=255, blank=True)
    callback = models.JSONField(null=True, blank=True, help_text="What Safaricom sent back, for reconciliation")

    created_at = models.DateTimeField(auto_now_add=True)
    completed_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ['-created_at']
        indexes = [models.Index(fields=['shipment', 'status'])]

    def __str__(self):
        return f"KES {self.amount} for {self.shipment} ({self.status})"
