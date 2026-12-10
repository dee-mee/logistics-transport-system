from rest_framework import serializers
from .models import Notification, NotificationPreference


class NotificationSerializer(serializers.ModelSerializer):
    # Where the driver was when a GPS alert (e.g. an SOS) was raised, so staff can open it on a map.
    location = serializers.SerializerMethodField()

    class Meta:
        model = Notification
        fields = ['id', 'user', 'type', 'title', 'message', 'read', 
                  'channel', 'delivery_status', 'external_message_id', 
                  'sent_at', 'delivered_at', 'error_message', 'retry_count',
                  'related_object_type', 'related_object_id', 'location', 'created_at']
        read_only_fields = ['id', 'created_at', 'sent_at', 'delivered_at']

    def _gps_alerts(self):
        """Load every GPS alert referenced by the notifications being serialized in one query."""
        cache = self.context.setdefault('_gps_alert_cache', None)
        if cache is not None:
            return cache
        from tracking.models import GPSAlert

        instances = self.parent.instance if isinstance(self.parent, serializers.ListSerializer) else [self.instance]
        ids = [n.related_object_id for n in (instances or [])
               if getattr(n, 'related_object_type', None) == 'GPSAlert' and n.related_object_id]
        cache = {
            str(a.id): a
            for a in GPSAlert.objects.filter(id__in=ids).select_related('driver__user', 'vehicle')
        } if ids else {}
        self.context['_gps_alert_cache'] = cache
        return cache

    def get_location(self, obj):
        if obj.related_object_type != 'GPSAlert' or not obj.related_object_id:
            return None
        alert = self._gps_alerts().get(str(obj.related_object_id))
        if alert is None or alert.lat is None or alert.lng is None:
            return None
        return {
            'lat': float(alert.lat),
            'lng': float(alert.lng),
            'address': alert.address or '',
            'accuracy_m': alert.accuracy_m,
            'location_at': alert.location_at.isoformat() if alert.location_at else None,
            'alert_type': alert.alert_type,
            'driver_name': (alert.driver.user.get_full_name() or alert.driver.user.username) if alert.driver_id else None,
            'vehicle_plate': alert.vehicle.plate_number if alert.vehicle_id else None,
            'reported_at': alert.created_at.isoformat(),
        }


class NotificationPreferenceSerializer(serializers.ModelSerializer):
    class Meta:
        model = NotificationPreference
        fields = [
            'id', 'user',
            'email_shipment_status', 'email_dispatch_assignment', 
            'email_gps_alert', 'email_maintenance_due', 'email_fuel_anomaly',
            'email_password_reset', 'email_account_verification',
            'sms_shipment_status', 'sms_dispatch_assignment', 
            'sms_gps_alert', 'sms_maintenance_due', 'sms_fuel_anomaly',
            'sms_password_reset', 'sms_account_verification',
            'in_app_shipment_status', 'in_app_dispatch_assignment',
            'in_app_gps_alert', 'in_app_maintenance_due', 'in_app_fuel_anomaly',
            'in_app_password_reset', 'in_app_account_verification',
            'daily_digest_enabled', 'daily_digest_time',
            'created_at', 'updated_at'
        ]
        read_only_fields = ['id', 'created_at', 'updated_at']