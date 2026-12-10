import uuid
from django.conf import settings
from django.db import models


class Customer(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    organization = models.ForeignKey('organizations.Organization', on_delete=models.CASCADE, related_name='customers', null=True, blank=True)
    user = models.OneToOneField(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="customer_profile", null=True, blank=True
    )
    company_name = models.CharField(max_length=150, blank=True)
    contact_name = models.CharField(max_length=150)
    contact_phone = models.CharField(max_length=20)
    contact_email = models.EmailField(blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        indexes = [models.Index(fields=['organization', 'contact_name'])]

    def __str__(self):
        return self.company_name or self.contact_name


class Shipment(models.Model):
    class Status(models.TextChoices):
        PENDING = "pending", "Pending"
        CONFIRMED = "confirmed", "Confirmed"
        ASSIGNED = "assigned", "Assigned"
        IN_TRANSIT = "in_transit", "In Transit"
        DELIVERED = "delivered", "Delivered"
        CANCELLED = "cancelled", "Cancelled"
        FAILED = "failed", "Failed"

    class Priority(models.TextChoices):
        STANDARD = "standard", "Standard"
        EXPRESS = "express", "Express"
        URGENT = "urgent", "Urgent"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    organization = models.ForeignKey('organizations.Organization', on_delete=models.CASCADE, related_name='shipments', null=True, blank=True)
    tracking_code = models.CharField(max_length=20, unique=True, editable=False)
    customer = models.ForeignKey(Customer, on_delete=models.CASCADE, related_name="shipments")
    driver = models.ForeignKey('fleet.Driver', on_delete=models.SET_NULL, null=True, blank=True, related_name="assigned_shipments")
    vehicle = models.ForeignKey('fleet.Vehicle', on_delete=models.SET_NULL, null=True, blank=True, related_name="assigned_shipments")

    pickup_address = models.CharField(max_length=255)
    pickup_lat = models.DecimalField(max_digits=9, decimal_places=6, null=True, blank=True)
    pickup_lng = models.DecimalField(max_digits=9, decimal_places=6, null=True, blank=True)
    pickup_contact_phone = models.CharField(max_length=20, blank=True)
    pickup_window_start = models.DateTimeField(null=True, blank=True)
    pickup_window_end = models.DateTimeField(null=True, blank=True)

    dropoff_address = models.CharField(max_length=255)
    dropoff_lat = models.DecimalField(max_digits=9, decimal_places=6, null=True, blank=True)
    dropoff_lng = models.DecimalField(max_digits=9, decimal_places=6, null=True, blank=True)
    dropoff_contact_phone = models.CharField(max_length=20, blank=True)

    cargo_description = models.CharField(max_length=255, blank=True)
    weight_kg = models.DecimalField(max_digits=10, decimal_places=2, default=0)
    priority = models.CharField(max_length=20, choices=Priority.choices, default=Priority.STANDARD)
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.PENDING)

    price = models.DecimalField(max_digits=10, decimal_places=2, null=True, blank=True)
    # How the price was worked out (distance, weight, priority...), from orders.pricing
    quote = models.JSONField(null=True, blank=True)
    distance_km = models.DecimalField(max_digits=8, decimal_places=1, null=True, blank=True,
                                      help_text="Road distance pickup to drop-off for a truck")

    class PaymentStatus(models.TextChoices):
        UNPAID = "unpaid", "Unpaid"
        PENDING = "pending", "Payment pending"
        PAID = "paid", "Paid"

    payment_status = models.CharField(max_length=10, choices=PaymentStatus.choices, default=PaymentStatus.UNPAID)
    paid_at = models.DateTimeField(null=True, blank=True)

    # Customer's rating of the delivery, once it's done
    rating = models.PositiveSmallIntegerField(null=True, blank=True)
    rating_comment = models.CharField(max_length=500, blank=True)
    rated_at = models.DateTimeField(null=True, blank=True)
    notes = models.TextField(blank=True)

    # Proof of delivery, captured by the driver at the dropoff stop
    delivered_at = models.DateTimeField(null=True, blank=True)
    recipient_name = models.CharField(max_length=150, blank=True)
    pod_signature = models.TextField(blank=True, help_text="Recipient signature as a PNG data URL")
    pod_photo = models.FileField(upload_to="pod/%Y/%m/", null=True, blank=True)
    delivery_notes = models.TextField(blank=True)
    failure_reason = models.CharField(max_length=255, blank=True)

    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    def save(self, *args, **kwargs):
        if not self.tracking_code:
            self.tracking_code = f"SHP-{uuid.uuid4().hex[:10].upper()}"
        super().save(*args, **kwargs)

    def __str__(self):
        return self.tracking_code



class PriceList(models.Model):
    """How an organization prices a delivery. One per organization; defaults suit Kenyan road freight.

    price = base_fee + per_km * km + per_tonne_km * tonnes * km, at least minimum_charge,
            times the priority multiplier, plus VAT.
    """
    organization = models.OneToOneField('organizations.Organization', on_delete=models.CASCADE, related_name='price_list')
    currency = models.CharField(max_length=3, default='KES')
    base_fee = models.DecimalField(max_digits=10, decimal_places=2, default=1500)
    per_km = models.DecimalField(max_digits=8, decimal_places=2, default=100)
    per_tonne_km = models.DecimalField(max_digits=8, decimal_places=2, default=8)
    minimum_charge = models.DecimalField(max_digits=10, decimal_places=2, default=2500)
    express_multiplier = models.DecimalField(max_digits=4, decimal_places=2, default=1.25)
    urgent_multiplier = models.DecimalField(max_digits=4, decimal_places=2, default=1.5)
    vat_percent = models.DecimalField(max_digits=5, decimal_places=2, default=16)
    updated_at = models.DateTimeField(auto_now=True)

    def __str__(self):
        return f"Price list for {self.organization}"


class ShipmentMessage(models.Model):
    """Chat on a shipment between the customer, dispatch and the driver."""
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    shipment = models.ForeignKey(Shipment, on_delete=models.CASCADE, related_name='messages')
    sender = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, related_name='shipment_messages')
    sender_role = models.CharField(max_length=20, blank=True)
    body = models.TextField(max_length=2000)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['created_at']

    def __str__(self):
        return f"{self.sender} on {self.shipment}: {self.body[:40]}"
