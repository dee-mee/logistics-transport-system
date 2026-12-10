from rest_framework import serializers
from permissions.permissions import get_org_role
from .models import Customer, PriceList, Shipment, ShipmentMessage


class CustomerSerializer(serializers.ModelSerializer):
    class Meta:
        model = Customer
        fields = ['id', 'organization', 'user', 'company_name', 'contact_name', 'contact_phone', 'contact_email', 'created_at']
        read_only_fields = ['id', 'created_at']


class PublicShipmentSerializer(serializers.ModelSerializer):
    """What anyone holding a tracking code may see: no prices, phone numbers or POD images."""
    status_display = serializers.CharField(source="get_status_display", read_only=True)
    events = serializers.SerializerMethodField()
    current_location = serializers.SerializerMethodField()
    eta = serializers.SerializerMethodField()

    class Meta:
        model = Shipment
        fields = [
            "tracking_code", "status", "status_display", "priority",
            "pickup_address", "dropoff_address", "pickup_lat", "pickup_lng", "dropoff_lat", "dropoff_lng",
            "pickup_window_start", "pickup_window_end", "delivered_at", "recipient_name",
            "created_at", "updated_at", "events", "current_location", "eta",
        ]

    def get_eta(self, obj):
        from .eta import shipment_eta
        return shipment_eta(obj)

    def get_events(self, obj):
        return [
            {
                "status": e.status,
                "description": e.location_description,
                "lat": e.lat,
                "lng": e.lng,
                "created_at": e.created_at,
            }
            for e in obj.status_events.all().order_by("created_at")
        ]

    def get_current_location(self, obj):
        from .eta import heading_to
        if heading_to(obj) is None:
            return None
        from tracking.models import VehicleLocationPing
        ping = (
            VehicleLocationPing.objects.filter(vehicle_id=obj.vehicle_id, lat__isnull=False)
            .order_by("-recorded_at").first()
        )
        if ping is None:
            return None
        return {"lat": ping.lat, "lng": ping.lng, "recorded_at": ping.recorded_at,
                "heading": float(ping.heading_deg) if ping.heading_deg is not None else None}


class ShipmentSerializer(serializers.ModelSerializer):
    customer_name = serializers.SerializerMethodField()
    # Only filled in when one shipment is fetched (context['include_eta']): it needs a road route
    eta = serializers.SerializerMethodField()
    driver_name = serializers.SerializerMethodField()
    driver_details = serializers.SerializerMethodField()
    vehicle_plate = serializers.CharField(source="vehicle.plate_number", read_only=True)
    customer_phone = serializers.CharField(source="customer.contact_phone", read_only=True, default="")

    class Meta:
        model = Shipment
        fields = "__all__"
        read_only_fields = [
            "tracking_code", "organization", "driver", "vehicle",
            "delivered_at", "recipient_name", "pod_signature", "pod_photo",
            "delivery_notes", "failure_reason",
            # set by the system: quote at booking, M-Pesa, the customer's rating endpoint
            "quote", "distance_km", "payment_status", "paid_at", "rating", "rating_comment", "rated_at",
        ]
        # Customers book for themselves; staff must name the customer (checked in the view)
        extra_kwargs = {"customer": {"required": False}}

    def get_eta(self, obj):
        if not self.context.get('include_eta'):
            return None
        from .eta import shipment_eta
        return shipment_eta(obj)

    def get_customer_name(self, obj):
        try:
            if hasattr(obj.customer, 'contact_name'):
                return obj.customer.contact_name
            elif hasattr(obj.customer, 'company_name'):
                return obj.customer.company_name
            return str(obj.customer)
        except Exception:
            return str(obj.customer)

    def get_driver_name(self, obj):
        try:
            if obj.driver and hasattr(obj.driver, 'user') and obj.driver.user:
                return obj.driver.user.get_full_name()
            elif obj.driver:
                return str(obj.driver)
            return None
        except Exception:
            return None
    
    def get_driver_details(self, obj):
        try:
            if not obj.driver:
                return None
            from fleet.serializers import DriverListSerializer
            data = DriverListSerializer(obj.driver).data
            request = self.context.get('request')
            if request and get_org_role(request.user) == 'customer':
                # A customer needs to recognise and reach their driver, not their licence or next of kin
                from django.db.models import Avg
                rating = Shipment.objects.filter(driver=obj.driver, rating__isnull=False).aggregate(r=Avg('rating'))['r']
                return {
                    'user_first_name': data.get('user_first_name'),
                    'user_name': data.get('user_name'),
                    'user_phone': data.get('user_phone'),
                    'vehicle_plate': obj.vehicle.plate_number if obj.vehicle_id else data.get('assigned_vehicle_plate'),
                    'vehicle_type': obj.vehicle.vehicle_type if obj.vehicle_id else None,
                    'rating': round(rating, 1) if rating else None,
                }
            return data
        except Exception:
            return None


class PriceListSerializer(serializers.ModelSerializer):
    class Meta:
        model = PriceList
        exclude = ['id', 'organization']
        read_only_fields = ['updated_at']

    def validate(self, attrs):
        for field, value in attrs.items():
            if field != 'currency' and value is not None and value < 0:
                raise serializers.ValidationError({field: 'Cannot be negative'})
        for field in ('express_multiplier', 'urgent_multiplier'):
            if field in attrs and attrs[field] < 1:
                raise serializers.ValidationError({field: 'A priority multiplier must be at least 1'})
        return attrs


class ShipmentMessageSerializer(serializers.ModelSerializer):
    sender_name = serializers.SerializerMethodField()
    mine = serializers.SerializerMethodField()

    class Meta:
        model = ShipmentMessage
        fields = ['id', 'shipment', 'sender_name', 'sender_role', 'body', 'created_at', 'mine']

    def get_sender_name(self, obj):
        if obj.sender is None:
            return 'Deleted user'
        return obj.sender.get_full_name() or obj.sender.username

    def get_mine(self, obj):
        request = self.context.get('request')
        return bool(request and obj.sender_id == request.user.id)
