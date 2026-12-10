from rest_framework import viewsets, generics, permissions, status
from rest_framework.decorators import action
from rest_framework.response import Response
from django_filters.rest_framework import DjangoFilterBackend
from django.db.models import OuterRef, Q, Subquery
from django.utils import timezone
from datetime import timedelta
from .models import ShipmentStatusEvent, VehicleLocationPing, Geofence, GPSAlert
from .serializers import (
    ShipmentStatusEventSerializer, VehicleLocationPingSerializer, VehicleLocationPingCreateSerializer,
    GeofenceSerializer, GPSAlertSerializerV2, GPSAlertUpdateSerializer, LiveMapDataSerializer
)
from orders.models import Shipment
from orders.serializers import PublicShipmentSerializer
from permissions.permissions import HasModuleAccess, get_org_role
from permissions.models import PermissionGroup, RolePermission


class ShipmentStatusEventViewSet(viewsets.ModelViewSet):
    """ViewSet for managing shipment status events."""
    module = PermissionGroup.Module.TRACKING
    permission_classes = [HasModuleAccess]
    action_access = {'report_driver_location': RolePermission.AccessLevel.VIEW}
    
    def get_queryset(self):
        queryset = ShipmentStatusEvent.objects.filter(
            shipment__organization=self.request.user.current_organization
        ).select_related("shipment")
        role = get_org_role(self.request.user)
        if role == 'driver':
            queryset = queryset.filter(shipment__driver__user=self.request.user)
        elif role == 'customer':
            queryset = queryset.filter(shipment__customer__user=self.request.user)
        return queryset
    
    serializer_class = ShipmentStatusEventSerializer
    filter_backends = [DjangoFilterBackend]
    filterset_fields = ["shipment", "status"]
    
    @action(detail=False, methods=['post'])
    def report_driver_location(self, request):
        """Allow drivers to report their current location at any time."""
        from fleet.models import Driver
        
        # Get the driver profile
        driver_profile = getattr(request.user, 'driver_profile', None)
        if not driver_profile:
            return Response(
                {'error': 'No driver profile found for this user'},
                status=status.HTTP_400_BAD_REQUEST
            )
        
        lat = request.data.get('lat')
        lng = request.data.get('lng')
        address = request.data.get('address', 'Location reported by driver')
        
        if not lat or not lng:
            return Response(
                {'error': 'Latitude and longitude are required'},
                status=status.HTTP_400_BAD_REQUEST
            )
        
        # Round to 6 decimal places
        lat = round(float(lat), 6)
        lng = round(float(lng), 6)
        
        try:
            # Create a status event for the driver's current location
            # We use a generic "driver_location" status or associate with any active shipment
            from orders.models import Shipment
            active_shipment = Shipment.objects.filter(
                driver=driver_profile,
                status__in=[Shipment.Status.ASSIGNED, Shipment.Status.IN_TRANSIT]
            ).first()
            
            if active_shipment:
                # Associate with active shipment
                event = ShipmentStatusEvent.objects.create(
                    shipment=active_shipment,
                    status=active_shipment.status,
                    location_description=f"Driver location: {address}",
                    lat=lat,
                    lng=lng
                )
            else:
                # No shipment to attach a status event to: keep the position as a vehicle ping
                # so it still shows on the live map and in the vehicle's history.
                vehicle = driver_profile.assigned_vehicle
                if vehicle is None:
                    return Response(
                        {'error': 'No active shipment or assigned vehicle to record this location against.'},
                        status=status.HTTP_400_BAD_REQUEST
                    )
                ping = VehicleLocationPing.objects.create(
                    organization=request.user.current_organization,
                    vehicle=vehicle,
                    driver=driver_profile,
                    lat=lat,
                    lng=lng,
                    address=str(address)[:255],
                    status_update='available',
                )
                return Response({
                    'message': 'Location recorded successfully',
                    'location_id': ping.id,
                    'lat': lat,
                    'lng': lng,
                    'address': address
                })
            
            return Response({
                'message': 'Location recorded successfully',
                'event_id': event.id,
                'lat': lat,
                'lng': lng,
                'address': address
            })
        except Exception as e:
            import traceback
            traceback.print_exc()
            return Response(
                {'error': f'Error recording location: {str(e)}'},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR
            )


SOS_LAST_KNOWN_MAX_AGE = timedelta(minutes=30)


# Browsers without Wi-Fi/GPS location (e.g. Brave on a computer) look up the internet
# address instead and get a city's official centre point, rounded to 4 decimals, with a
# made-up "1 m" accuracy. Treat those as what they are: city-level guesses.
CITY_LEVEL_ACCURACY_M = 20000


def _looks_like_city_lookup(lat, lng):
    return all(abs(v * 1e4 - round(v * 1e4)) < 1e-6 for v in (float(lat), float(lng)))


def _trusted_accuracy(lat, lng, reported):
    if lat is not None and lng is not None and _looks_like_city_lookup(lat, lng):
        return CITY_LEVEL_ACCURACY_M
    return reported


def _accuracy(value):
    """Accuracy in whole metres from the device, or None when missing or nonsense."""
    try:
        metres = float(value)
    except (TypeError, ValueError):
        return None
    if metres != metres or metres < 0:  # NaN or negative
        return None
    return min(int(round(metres)), 1_000_000)


class VehicleLocationPingViewSet(viewsets.ModelViewSet):
    """ViewSet for managing manual vehicle location updates from drivers."""
    module = PermissionGroup.Module.TRACKING
    permission_classes = [HasModuleAccess]
    action_access = {'report_location': RolePermission.AccessLevel.VIEW, 'my_last': RolePermission.AccessLevel.VIEW}
    
    def get_queryset(self):
        return VehicleLocationPing.objects.filter(
            organization=self.request.user.current_organization
        ).select_related("vehicle", "driver").order_by("-recorded_at")
    
    def get_serializer_class(self):
        if self.action == 'create':
            return VehicleLocationPingCreateSerializer
        return VehicleLocationPingSerializer
    
    def perform_create(self, serializer):
        # Auto-set organization from vehicle
        vehicle = serializer.validated_data.get('vehicle')
        if vehicle:
            if vehicle.organization != self.request.user.current_organization:
                from rest_framework.exceptions import PermissionDenied
                raise PermissionDenied("Vehicle does not belong to your organization")
            serializer.save(organization=vehicle.organization)
        else:
            serializer.save(organization=self.request.user.current_organization)
    
    filter_backends = [DjangoFilterBackend]
    filterset_fields = ["vehicle", "driver", "status_update"]
    
    @action(detail=False, methods=['get'])
    def my_last(self, request):
        """The signed-in driver's own last reported position, so their app can show the truck at once."""
        ping = (
            VehicleLocationPing.objects.filter(driver__user=request.user, lat__isnull=False, lng__isnull=False)
            .order_by('-recorded_at').first()
        )
        if ping is None:
            return Response({'position': None})
        return Response({'position': {
            'lat': float(ping.lat), 'lng': float(ping.lng),
            'heading': float(ping.heading_deg) if ping.heading_deg is not None else None,
            'accuracy_m': ping.accuracy_m, 'recorded_at': ping.recorded_at.isoformat(),
        }})

    @action(detail=False, methods=['post'])
    def report_location(self, request):
        """Driver reports current position (phone GPS or manual), optionally with
        speed, heading and odometer so trip distance can be computed."""
        driver_profile = getattr(request.user, 'driver_profile', None)
        if not driver_profile:
            return Response({'error': 'No driver profile found for this user'}, status=status.HTTP_400_BAD_REQUEST)

        try:
            lat = round(float(request.data.get('lat')), 6)
            lng = round(float(request.data.get('lng')), 6)
        except (TypeError, ValueError):
            return Response({'error': 'Latitude and longitude are required'}, status=status.HTTP_400_BAD_REQUEST)
        if not (-90 <= lat <= 90 and -180 <= lng <= 180):
            return Response({'error': 'Coordinates are out of range'}, status=status.HTTP_400_BAD_REQUEST)

        optional = {}
        accuracy = _trusted_accuracy(lat, lng, _accuracy(request.data.get('accuracy_m')))
        if accuracy is not None:
            optional['accuracy_m'] = accuracy
        for field in ('speed_kmh', 'heading_deg', 'odometer_km'):
            value = request.data.get(field)
            if value in (None, ''):
                continue
            try:
                optional[field] = round(float(value), 2)
            except (TypeError, ValueError):
                return Response({'error': f'{field} must be a number'}, status=status.HTTP_400_BAD_REQUEST)
            if optional[field] < 0:
                return Response({'error': f'{field} cannot be negative'}, status=status.HTTP_400_BAD_REQUEST)

        address = request.data.get('address') or 'Location reported by driver'
        vehicle = driver_profile.assigned_vehicle
        active_shipment = Shipment.objects.filter(
            driver=driver_profile,
            status__in=[Shipment.Status.ASSIGNED, Shipment.Status.IN_TRANSIT]
        ).order_by('-status').first()
        if vehicle is None and active_shipment is not None:
            vehicle = active_shipment.vehicle
        if vehicle is None:
            return Response(
                {'error': 'No vehicle assigned to driver. Please assign a vehicle before reporting location.'},
                status=status.HTTP_400_BAD_REQUEST
            )

        location_ping = VehicleLocationPing.objects.create(
            organization=request.user.current_organization,
            vehicle=vehicle,
            driver=driver_profile,
            lat=lat,
            lng=lng,
            address=address[:255],
            # trip_id holds the active shipment's id; the shipment history endpoints key off it
            trip_id=active_shipment.id if active_shipment else None,
            status_update='on_trip' if active_shipment else 'available',
            **optional,
        )
        if 'odometer_km' in optional and optional['odometer_km'] > vehicle.current_odometer:
            vehicle.current_odometer = int(optional['odometer_km'])
            vehicle.save(update_fields=['current_odometer', 'updated_at'])

        return Response({
            'message': 'Location recorded successfully',
            'location_id': location_ping.id,
            'lat': lat,
            'lng': lng,
            'accuracy_m': accuracy,
            'address': address
        })

    def _latest_per_vehicle(self):
        latest_id = VehicleLocationPing.objects.filter(
            vehicle=OuterRef('vehicle')
        ).order_by('-recorded_at').values('id')[:1]
        return self.get_queryset().filter(id=Subquery(latest_id), lat__isnull=False, lng__isnull=False)

    @action(detail=True, methods=['post'])
    def verify(self, request, pk=None):
        """Verify a location update (dispatcher action)."""
        location = self.get_object()
        location.is_verified = True
        location.verified_by = request.user
        location.verified_at = timezone.now()
        location.save()
        return Response(VehicleLocationPingSerializer(location).data)
    
    @action(detail=False, methods=['get'])
    def latest(self, request):
        """Get latest location for all vehicles."""
        serializer = VehicleLocationPingSerializer(self._latest_per_vehicle(), many=True)
        return Response(serializer.data)
    
    @action(detail=False, methods=['get'])
    def history_for_shipment(self, request):
        """Get all manual location pings for a shipment, ordered oldest to newest."""
        shipment_id = request.query_params.get('shipment_id')
        if not shipment_id:
            return Response(
                {'error': 'shipment_id parameter is required'},
                status=status.HTTP_400_BAD_REQUEST
            )

        try:
            history = VehicleLocationPing.objects.filter(
                organization=request.user.current_organization,
                trip_id=shipment_id
            ).select_related('vehicle', 'driver').order_by('recorded_at')

            serializer = VehicleLocationPingSerializer(history, many=True)
            return Response({'data': serializer.data}, status=status.HTTP_200_OK)
        except Exception as e:
            return Response(
                {'error': f'Error fetching location history: {str(e)}'},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR
            )

    @action(detail=False, methods=['get'])
    def latest_for_shipment(self, request):
        """Get latest location ping for a specific shipment."""
        shipment_id = request.query_params.get('shipment_id')
        if not shipment_id:
            return Response(
                {'error': 'shipment_id parameter is required'},
                status=status.HTTP_400_BAD_REQUEST
            )
        
        try:
            # Get the latest location ping for this shipment
            latest_location = VehicleLocationPing.objects.filter(
                organization=request.user.current_organization,
                trip_id=shipment_id
            ).order_by('-recorded_at').first()
            
            if not latest_location:
                return Response({'data': None}, status=status.HTTP_200_OK)
            
            serializer = VehicleLocationPingSerializer(latest_location)
            return Response({'data': serializer.data}, status=status.HTTP_200_OK)
        except Exception as e:
            return Response(
                {'error': f'Error fetching latest location: {str(e)}'},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR
            )
    
    @action(detail=False, methods=['get'])
    def live_map(self, request):
        """Get data for live map display."""
        vehicle_locations = {
            ping.vehicle_id: ping
            for ping in self._latest_per_vehicle().select_related('vehicle', 'driver__user')
        }
        
        # Check which vehicles are currently on active trips (same org only)
        from orders.models import Shipment
        active_shipments = Shipment.objects.filter(
            organization=request.user.current_organization,
            status__in=[Shipment.Status.ASSIGNED, Shipment.Status.IN_TRANSIT]
        ).select_related('vehicle', 'driver')
        
        # Create a set of vehicle IDs that are on active trips
        busy_vehicle_ids = set()
        for shipment in active_shipments:
            if shipment.vehicle_id:
                busy_vehicle_ids.add(shipment.vehicle_id)
        
        # Format for live map
        map_data = []
        for location in vehicle_locations.values():
            # Determine actual status based on whether vehicle is on active trip
            if location.vehicle_id in busy_vehicle_ids:
                actual_status = 'on_trip'  # Vehicle is busy on a trip
            else:
                actual_status = location.vehicle.status  # Use vehicle's stored status
            
            map_data.append({
                'vehicle_id': location.vehicle_id,
                'plate_number': location.vehicle.plate_number,
                'lat': float(location.lat),
                'lng': float(location.lng),
                'speed_kmh': float(location.speed_kmh) if location.speed_kmh else None,
                'heading_deg': float(location.heading_deg) if location.heading_deg else None,
                'status': actual_status,
                'driver_name': location.driver.user.get_full_name() if location.driver else None,
                'last_update': location.recorded_at.isoformat(),
                'vehicle_type': location.vehicle.vehicle_type,
                'address': location.address,
                'accuracy_m': location.accuracy_m,
                'status_update': location.status_update
            })
        
        serializer = LiveMapDataSerializer(map_data, many=True)
        return Response(serializer.data)


class GeofenceViewSet(viewsets.ModelViewSet):
    """ViewSet for managing geofences (delivery zones, restricted areas)."""
    module = PermissionGroup.Module.TRACKING
    permission_classes = [HasModuleAccess]
    serializer_class = GeofenceSerializer
    
    def get_queryset(self):
        return Geofence.objects.filter(
            organization=self.request.user.current_organization
        ).prefetch_related('vehicles')
    
    def perform_create(self, serializer):
        serializer.save(organization=self.request.user.current_organization)
    
    filter_backends = [DjangoFilterBackend]
    filterset_fields = ["geofence_type", "status", "boundary_type"]
    search_fields = ["name", "description", "address"]


class GPSAlertViewSet(viewsets.ModelViewSet):
    """ViewSet for managing manual GPS alerts from drivers/dispatchers."""
    module = PermissionGroup.Module.TRACKING
    permission_classes = [HasModuleAccess]
    action_access = {'sos': RolePermission.AccessLevel.VIEW}
    
    def get_queryset(self):
        queryset = GPSAlert.objects.filter(
            organization=self.request.user.current_organization
        ).select_related("vehicle", "driver", "shipment").order_by("-created_at")
        # Alerts (SOS above all) carry drivers' locations and emergencies: fleet staff only.
        # Drivers see their own; customers none.
        role = get_org_role(self.request.user)
        if role == 'customer':
            return queryset.none()
        if role == 'driver':
            return queryset.filter(driver__user=self.request.user)
        return queryset
    
    def get_serializer_class(self):
        if self.action in ['update', 'partial_update']:
            return GPSAlertUpdateSerializer
        return GPSAlertSerializerV2
    
    def perform_create(self, serializer):
        # Auto-set organization from vehicle
        vehicle = serializer.validated_data.get('vehicle')
        if vehicle:
            if vehicle.organization != self.request.user.current_organization:
                from rest_framework.exceptions import PermissionDenied
                raise PermissionDenied("Vehicle does not belong to your organization")
            serializer.save(organization=vehicle.organization)
        else:
            serializer.save(organization=self.request.user.current_organization)
    
    filter_backends = [DjangoFilterBackend]
    filterset_fields = ["vehicle", "alert_type", "severity", "status"]
    search_fields = ["title", "description", "vehicle__plate_number"]
    
    @action(detail=True, methods=['post'])
    def acknowledge(self, request, pk=None):
        """Acknowledge a GPS alert."""
        alert = self.get_object()
        alert.status = GPSAlert.Status.ACKNOWLEDGED
        alert.acknowledged_at = timezone.now()
        alert.acknowledged_by = request.user
        alert.save()
        return Response(GPSAlertSerializerV2(alert).data)
    
    @action(detail=True, methods=['post'])
    def resolve(self, request, pk=None):
        """Resolve a GPS alert."""
        alert = self.get_object()
        serializer = GPSAlertUpdateSerializer(alert, data=request.data, partial=True)
        
        if serializer.is_valid():
            alert.status = GPSAlert.Status.RESOLVED
            alert.resolved_at = timezone.now()
            alert.resolved_by = request.user
            alert.resolution_notes = serializer.validated_data.get('resolution_notes', '')
            alert.save()
            return Response(GPSAlertSerializerV2(alert).data)
        
        return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)
    
    @action(detail=False, methods=['post'])
    def sos(self, request):
        """Driver panic button: raises an urgent SOS alert that notifies all ops staff."""
        driver = getattr(request.user, 'driver_profile', None)
        if driver is None:
            return Response({'error': 'Only drivers can raise an SOS'}, status=status.HTTP_403_FORBIDDEN)

        shipment = Shipment.objects.filter(
            driver=driver, status__in=[Shipment.Status.ASSIGNED, Shipment.Status.IN_TRANSIT]
        ).order_by('-status').first()
        vehicle = driver.assigned_vehicle or (shipment.vehicle if shipment else None)

        try:
            lat = round(float(request.data.get('lat')), 6)
            lng = round(float(request.data.get('lng')), 6)
            if not (-90 <= lat <= 90 and -180 <= lng <= 180):
                raise ValueError
        except (TypeError, ValueError):
            lat = lng = None
        accuracy = _trusted_accuracy(lat, lng, _accuracy(request.data.get('accuracy_m')))
        location_at = timezone.now() if lat is not None else None
        address = (request.data.get('address') or '')[:255]

        # The phone couldn't get a fix: use the truck's last position, but only a recent one,
        # and say how old it is. An old position would send help to the wrong place.
        if lat is None and vehicle is not None:
            last = VehicleLocationPing.objects.filter(
                vehicle=vehicle, lat__isnull=False,
                recorded_at__gte=timezone.now() - SOS_LAST_KNOWN_MAX_AGE,
            ).order_by('-recorded_at').first()
            if last:
                lat, lng, accuracy, location_at = last.lat, last.lng, last.accuracy_m, last.recorded_at
                local = timezone.localtime(last.recorded_at).strftime('%H:%M')
                address = f"Last known position at {local} (phone had no GPS fix)"
            else:
                address = "Location unavailable: the phone had no GPS fix"

        name = request.user.get_full_name() or request.user.username
        alert = GPSAlert.objects.create(
            organization=request.user.current_organization,
            vehicle=vehicle,
            driver=driver,
            shipment=shipment,
            alert_type=GPSAlert.AlertType.SOS,
            severity=GPSAlert.Severity.URGENT,
            title=f"SOS from {name}",
            description=request.data.get('message') or f"{name} pressed the SOS button and needs help.",
            lat=lat,
            lng=lng,
            accuracy_m=accuracy,
            location_at=location_at,
            address=address,
        )
        return Response(GPSAlertSerializerV2(alert).data, status=status.HTTP_201_CREATED)

    @action(detail=False, methods=['get'])
    def active(self, request):
        """Get active alerts."""
        active_alerts = self.get_queryset().filter(status=GPSAlert.Status.ACTIVE)
        serializer = self.get_serializer(active_alerts, many=True)
        return Response(serializer.data)


class PublicShipmentTrackingView(generics.RetrieveAPIView):
    """Public endpoint: GET /api/tracking/track/<tracking_code>/ — no auth required."""

    queryset = Shipment.objects.prefetch_related("status_events")
    serializer_class = PublicShipmentSerializer
    lookup_field = "tracking_code"
    permission_classes = [permissions.AllowAny]
    authentication_classes = []

    def get_object(self):
        code = self.kwargs["tracking_code"].strip().upper()
        return generics.get_object_or_404(self.get_queryset(), tracking_code=code)