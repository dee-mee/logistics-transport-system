from rest_framework import serializers
from .models import Trip, TripStop


class TripStopSerializer(serializers.ModelSerializer):
    shipment_tracking_code = serializers.CharField(source="shipment.tracking_code", read_only=True)
    shipment_status = serializers.CharField(source="shipment.status", read_only=True)
    pickup_address = serializers.CharField(source="shipment.pickup_address", read_only=True)
    dropoff_address = serializers.CharField(source="shipment.dropoff_address", read_only=True)
    pickup_contact_phone = serializers.CharField(source="shipment.pickup_contact_phone", read_only=True)
    dropoff_contact_phone = serializers.CharField(source="shipment.dropoff_contact_phone", read_only=True)
    cargo_description = serializers.CharField(source="shipment.cargo_description", read_only=True)
    recipient_name = serializers.CharField(source="shipment.recipient_name", read_only=True)
    # Where the stop is, so the driver app can open turn-by-turn navigation
    pickup_lat = serializers.DecimalField(source="shipment.pickup_lat", max_digits=9, decimal_places=6, read_only=True)
    pickup_lng = serializers.DecimalField(source="shipment.pickup_lng", max_digits=9, decimal_places=6, read_only=True)
    dropoff_lat = serializers.DecimalField(source="shipment.dropoff_lat", max_digits=9, decimal_places=6, read_only=True)
    dropoff_lng = serializers.DecimalField(source="shipment.dropoff_lng", max_digits=9, decimal_places=6, read_only=True)

    class Meta:
        model = TripStop
        fields = "__all__"
        read_only_fields = ["completed_at"]


class TripSerializer(serializers.ModelSerializer):
    stops = TripStopSerializer(many=True, read_only=True)
    vehicle_plate = serializers.CharField(source="vehicle.plate_number", read_only=True)
    driver_name = serializers.CharField(source="driver.user.get_full_name", read_only=True)
    organization_name = serializers.CharField(source="organization.name", read_only=True)
    stops_total = serializers.SerializerMethodField()
    stops_completed = serializers.SerializerMethodField()

    class Meta:
        model = Trip
        fields = "__all__"
        read_only_fields = ["reference", "organization", "status", "actual_start", "actual_end"]

    def get_stops_total(self, obj):
        return len(obj.stops.all())

    def get_stops_completed(self, obj):
        return sum(1 for s in obj.stops.all() if s.completed_at)

    def validate(self, attrs):
        request = self.context.get('request')
        org = getattr(getattr(request, 'user', None), 'current_organization', None)
        for field in ('driver', 'vehicle'):
            obj = attrs.get(field)
            if obj is not None and org is not None and obj.organization_id != org.id:
                raise serializers.ValidationError({field: f"This {field} does not belong to your organization"})
        return attrs
