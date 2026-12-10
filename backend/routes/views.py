from rest_framework import viewsets, permissions, status
from rest_framework.decorators import action
from rest_framework.response import Response
from rest_framework.views import APIView
from django_filters.rest_framework import DjangoFilterBackend
from django.utils import timezone
from datetime import timedelta
from .models import Route, RouteStop, RouteOptimization, RouteTemplate
from . import planning, road_network
from .serializers import (
    RouteSerializer, RouteListSerializer, RouteStopSerializer, RouteStopCreateSerializer,
    RouteOptimizationSerializer, RouteOptimizationCreateSerializer, RouteTemplateSerializer,
    RouteFromTemplateSerializer
)
from permissions.permissions import HasModuleAccess
from permissions.models import PermissionGroup, RolePermission


class RouteViewSet(viewsets.ModelViewSet):
    """ViewSet for managing routes."""
    module = PermissionGroup.Module.ROUTES
    permission_classes = [HasModuleAccess]
    # Drivers run their own routes (object permissions limit them to routes they drive)
    action_access = {'start': RolePermission.AccessLevel.VIEW, 'complete': RolePermission.AccessLevel.VIEW}
    
    def get_queryset(self):
        return Route.objects.filter(
            organization=self.request.user.current_organization
        ).select_related('vehicle', 'driver').prefetch_related('stops').order_by('-planned_start_time')
    
    def get_serializer_class(self):
        if self.action == 'list':
            return RouteListSerializer
        return RouteSerializer
    
    def perform_create(self, serializer):
        serializer.save(organization=self.request.user.current_organization)
    
    filter_backends = [DjangoFilterBackend]
    filterset_fields = ["route_type", "status", "optimization_level", "vehicle", "driver"]
    search_fields = ["name", "description"]
    
    @action(detail=True, methods=['post'])
    def assign(self, request, pk=None):
        """Assign vehicle and driver to route."""
        route = self.get_object()
        vehicle_id = request.data.get('vehicle_id')
        driver_id = request.data.get('driver_id')
        
        if vehicle_id:
            from fleet.models import Vehicle
            try:
                vehicle = Vehicle.objects.get(
                    id=vehicle_id,
                    organization=self.request.user.current_organization
                )
                route.vehicle = vehicle
            except Vehicle.DoesNotExist:
                return Response(
                    {'error': 'Vehicle not found'},
                    status=status.HTTP_404_NOT_FOUND
                )
        
        if driver_id:
            from fleet.models import Driver
            try:
                driver = Driver.objects.get(
                    id=driver_id,
                    organization=self.request.user.current_organization
                )
                route.driver = driver
            except Driver.DoesNotExist:
                return Response(
                    {'error': 'Driver not found'},
                    status=status.HTTP_404_NOT_FOUND
                )
        
        if route.status == Route.Status.PLANNED:
            route.status = Route.Status.ASSIGNED
        route.save()
        return Response(RouteSerializer(route).data)
    
    @action(detail=True, methods=['post'])
    def start(self, request, pk=None):
        """Start route execution."""
        route = self.get_object()
        if route.status not in [Route.Status.PLANNED, Route.Status.ASSIGNED]:
            return Response(
                {'error': 'Route cannot be started in current status'},
                status=status.HTTP_400_BAD_REQUEST
            )
        
        route.status = Route.Status.IN_PROGRESS
        route.actual_start_time = timezone.now()
        route.save()
        return Response(RouteSerializer(route).data)
    
    @action(detail=True, methods=['post'])
    def complete(self, request, pk=None):
        """Complete route execution."""
        route = self.get_object()
        if route.status != Route.Status.IN_PROGRESS:
            return Response(
                {'error': 'Route is not in progress'},
                status=status.HTTP_400_BAD_REQUEST
            )
        
        route.status = Route.Status.COMPLETED
        route.actual_end_time = timezone.now()
        
        # Calculate actual duration
        if route.actual_start_time:
            duration = route.actual_end_time - route.actual_start_time
            route.actual_duration_minutes = int(duration.total_seconds() / 60)
        
        route.save()
        return Response(RouteSerializer(route).data)
    
    @action(detail=True, methods=['post'])
    def add_stop(self, request, pk=None):
        """Append a stop to the route."""
        route = self.get_object()
        serializer = RouteStopCreateSerializer(data=request.data)
        if not serializer.is_valid():
            return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)

        shipment = serializer.validated_data.get('shipment')
        if shipment is not None and shipment.organization_id != route.organization_id:
            return Response({'error': 'Shipment does not belong to your organization'}, status=status.HTTP_400_BAD_REQUEST)

        last_stop = route.stops.order_by('-sequence_number').first()
        sequence_number = (last_stop.sequence_number + 1) if last_stop else 1
        route_stop = serializer.save(route=route, sequence_number=sequence_number)
        planning.recalculate(route)
        route_stop.refresh_from_db()
        return Response(RouteStopSerializer(route_stop).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=['post'])
    def add_shipment(self, request, pk=None):
        """Add a shipment's pickup and delivery as two stops at the end of the route."""
        from orders.models import Shipment

        route = self.get_object()
        shipment = Shipment.objects.filter(
            id=request.data.get('shipment_id'), organization=route.organization
        ).select_related('customer').first()
        if shipment is None:
            return Response({'error': 'Shipment not found'}, status=status.HTTP_404_NOT_FOUND)
        if route.stops.filter(shipment=shipment).exists():
            return Response({'error': f'{shipment.tracking_code} is already on this route'}, status=status.HTTP_400_BAD_REQUEST)
        missing = [label for label, lat in (('pickup', shipment.pickup_lat), ('dropoff', shipment.dropoff_lat)) if lat is None]
        if missing:
            return Response(
                {'error': f"{shipment.tracking_code} has no coordinates for its {' and '.join(missing)} address"},
                status=status.HTTP_400_BAD_REQUEST,
            )

        last_stop = route.stops.order_by('-sequence_number').first()
        seq = (last_stop.sequence_number + 1) if last_stop else 1
        contact = shipment.customer.contact_name if shipment.customer_id else ''
        RouteStop.objects.create(
            route=route, shipment=shipment, sequence_number=seq, stop_type=RouteStop.StopType.PICKUP,
            name=f"Pickup {shipment.tracking_code}", address=shipment.pickup_address,
            lat=shipment.pickup_lat, lng=shipment.pickup_lng,
            contact_person=contact, contact_phone=shipment.pickup_contact_phone,
        )
        RouteStop.objects.create(
            route=route, shipment=shipment, sequence_number=seq + 1, stop_type=RouteStop.StopType.DELIVERY,
            name=f"Deliver {shipment.tracking_code}", address=shipment.dropoff_address,
            lat=shipment.dropoff_lat, lng=shipment.dropoff_lng,
            contact_person=contact, contact_phone=shipment.dropoff_contact_phone,
            requires_signature=True,
        )
        planning.recalculate(route)
        return Response(RouteSerializer(Route.objects.get(pk=route.pk)).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=['post'])
    def remove_stop(self, request, pk=None):
        route = self.get_object()
        deleted, _ = route.stops.filter(id=request.data.get('stop_id')).delete()
        if not deleted:
            return Response({'error': 'Stop not found on this route'}, status=status.HTTP_404_NOT_FOUND)
        planning.apply_order(route, [s.id for s in route.stops.order_by('sequence_number')])
        return Response(RouteSerializer(Route.objects.get(pk=route.pk)).data)

    @action(detail=True, methods=['post'])
    def reorder(self, request, pk=None):
        """Set the stop order explicitly: {"stop_ids": [...]}"""
        route = self.get_object()
        stop_ids = request.data.get('stop_ids') or []
        if not isinstance(stop_ids, list) or not stop_ids:
            return Response({'error': 'stop_ids must be a non-empty list'}, status=status.HTTP_400_BAD_REQUEST)
        planning.apply_order(route, stop_ids)
        return Response(RouteSerializer(Route.objects.get(pk=route.pk)).data)

    @action(detail=True, methods=['get'])
    def geometry(self, request, pk=None):
        """The line to draw for the route: along the truck road network when available,
        otherwise straight lines between the stops."""
        route = self.get_object()
        stops = list(route.stops.order_by('sequence_number'))
        points = [[float(s.lat), float(s.lng)] for s in stops]
        road = road_network.truck_route(points) if len(points) > 1 else None
        if road:
            return Response({'on_roads': True, 'shape': road['shape'], 'km': road['km'], 'minutes': road['minutes'],
                             'steps': road.get('steps', [])})
        return Response({'on_roads': False, 'shape': points, 'km': None, 'minutes': None})

    @action(detail=True, methods=['post'])
    def optimize(self, request, pk=None):
        """Find a shorter stop order (nearest neighbour + 2-opt, first stop fixed).
        Pass {"apply": true} to renumber the stops in the optimized order."""
        route = self.get_object()
        stops = list(route.stops.order_by('sequence_number'))
        optimization = RouteOptimization.objects.create(
            organization=route.organization,
            route=route,
            method=RouteOptimization.OptimizationMethod.NEAREST_NEIGHBOR,
            status=RouteOptimization.Status.RUNNING,
            started_at=timezone.now(),
        )
        if len(stops) < 3:
            optimization.status = RouteOptimization.Status.FAILED
            optimization.error_message = "Need at least 3 stops to optimize (the first stop is the fixed start)"
            optimization.completed_at = timezone.now()
            optimization.save()
            return Response(RouteOptimizationSerializer(optimization).data, status=status.HTTP_400_BAD_REQUEST)

        ordered, original, optimized = planning.optimize_order(stops)
        savings = original.km - optimized.km
        optimization.original_distance_km = round(original.km, 2)
        optimization.optimized_distance_km = round(optimized.km, 2)
        optimization.distance_savings_km = round(savings, 2)
        optimization.distance_savings_percent = round(savings / original.km * 100, 2) if original.km else 0
        optimization.original_duration_minutes = original.minutes
        optimization.optimized_duration_minutes = optimized.minutes
        optimization.duration_savings_minutes = max(
            optimization.original_duration_minutes - optimization.optimized_duration_minutes, 0
        )
        optimization.optimized_stop_order = [str(stop.id) for stop in ordered]
        optimization.status = RouteOptimization.Status.COMPLETED
        optimization.completed_at = timezone.now()
        optimization.save()

        if str(request.data.get('apply', '')).lower() in ('1', 'true', 'yes'):
            planning.apply_order(route, optimization.optimized_stop_order)
            route.optimization_level = Route.OptimizationLevel.BASIC
            route.save(update_fields=['optimization_level', 'updated_at'])

        return Response(RouteOptimizationSerializer(optimization).data)


class RouteStopViewSet(viewsets.ModelViewSet):
    """ViewSet for managing route stops."""
    module = PermissionGroup.Module.ROUTES
    permission_classes = [HasModuleAccess]
    action_access = {'update_status': RolePermission.AccessLevel.VIEW}
    serializer_class = RouteStopSerializer
    
    def get_queryset(self):
        return RouteStop.objects.filter(
            route__organization=self.request.user.current_organization
        ).select_related('route', 'shipment').order_by('route', 'sequence_number')
    
    def get_serializer_class(self):
        if self.action == 'create':
            return RouteStopCreateSerializer
        return RouteStopSerializer
    
    filter_backends = [DjangoFilterBackend]
    filterset_fields = ["route", "stop_type", "status", "shipment"]
    search_fields = ["name", "address"]
    
    @action(detail=True, methods=['post'])
    def update_status(self, request, pk=None):
        """Update stop status and times."""
        stop = self.get_object()
        new_status = request.data.get('status')
        
        if new_status not in dict(RouteStop.Status.choices):
            return Response(
                {'error': 'Invalid status'},
                status=status.HTTP_400_BAD_REQUEST
            )
        
        stop.status = new_status
        
        # Update times based on status
        if new_status == RouteStop.Status.ARRIVED:
            stop.actual_arrival_time = timezone.now()
        elif new_status == RouteStop.Status.COMPLETED:
            stop.actual_departure_time = timezone.now()
        
        stop.save()
        return Response(RouteStopSerializer(stop).data)


class RouteOptimizationViewSet(viewsets.ModelViewSet):
    """ViewSet for managing route optimizations."""
    module = PermissionGroup.Module.ROUTES
    permission_classes = [HasModuleAccess]
    serializer_class = RouteOptimizationSerializer
    
    def get_queryset(self):
        return RouteOptimization.objects.filter(
            organization=self.request.user.current_organization
        ).select_related('route').order_by('-created_at')
    
    def get_serializer_class(self):
        if self.action == 'create':
            return RouteOptimizationCreateSerializer
        return RouteOptimizationSerializer
    
    def perform_create(self, serializer):
        serializer.save(organization=self.request.user.current_organization)
    
    filter_backends = [DjangoFilterBackend]
    filterset_fields = ["route", "method", "status"]
    search_fields = ["route__name"]


class RouteTemplateViewSet(viewsets.ModelViewSet):
    """ViewSet for managing route templates."""
    module = PermissionGroup.Module.ROUTES
    permission_classes = [HasModuleAccess]
    serializer_class = RouteTemplateSerializer
    
    def get_queryset(self):
        return RouteTemplate.objects.filter(
            organization=self.request.user.current_organization
        ).order_by('name')
    
    def perform_create(self, serializer):
        serializer.save(organization=self.request.user.current_organization)
    
    filter_backends = [DjangoFilterBackend]
    filterset_fields = ["template_type", "is_active"]
    search_fields = ["name", "description"]
    
    @action(detail=True, methods=['post'])
    def create_route(self, request, pk=None):
        """Create a route from this template."""
        template = self.get_object()
        serializer = RouteFromTemplateSerializer(data=request.data)
        
        if serializer.is_valid():
            # Create route from template
            route = Route.objects.create(
                organization=self.request.user.current_organization,
                name=serializer.validated_data['route_name'],
                planned_start_time=serializer.validated_data['planned_start_time'],
                optimization_level=Route.OptimizationLevel.NONE,
                route_type=Route.RouteType.DELIVERY
            )
            
            # Assign vehicle and driver if provided
            if serializer.validated_data.get('vehicle_id'):
                from fleet.models import Vehicle
                try:
                    route.vehicle = Vehicle.objects.get(
                        id=serializer.validated_data['vehicle_id'],
                        organization=self.request.user.current_organization
                    )
                except Vehicle.DoesNotExist:
                    pass
            
            if serializer.validated_data.get('driver_id'):
                from fleet.models import Driver
                try:
                    route.driver = Driver.objects.get(
                        id=serializer.validated_data['driver_id'],
                        organization=self.request.user.current_organization
                    )
                except Driver.DoesNotExist:
                    pass
            
            route.save()
            
            # Add stops from template or custom stops
            stops_data = serializer.validated_data.get('stops', [])
            if stops_data:
                for idx, stop_data in enumerate(stops_data, 1):
                    RouteStop.objects.create(
                        route=route,
                        sequence_number=idx,
                        **stop_data
                    )
            
            # Increment template usage count
            template.usage_count += 1
            template.save()
            
            return Response(RouteSerializer(route).data)
        
        return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)


class RoadRouteView(APIView):
    """POST {"points": [[lat, lng], ...]} -> the truck route through them on real roads.

    Used by the maps so every route the app draws keeps trucks off restricted roads.
    Returns on_roads=false (and the points themselves) when no road route is available.
    """
    permission_classes = [permissions.IsAuthenticated]
    MAX_POINTS = 100

    def post(self, request):
        raw = request.data.get('points')
        try:
            points = [(float(lat), float(lng)) for lat, lng in raw]
        except (TypeError, ValueError):
            return Response({'error': 'points must be a list of [lat, lng] pairs'}, status=status.HTTP_400_BAD_REQUEST)
        if not 2 <= len(points) <= self.MAX_POINTS:
            return Response({'error': f'Send between 2 and {self.MAX_POINTS} points'}, status=status.HTTP_400_BAD_REQUEST)
        if any(not (-90 <= lat <= 90 and -180 <= lng <= 180) for lat, lng in points):
            return Response({'error': 'Coordinates out of range'}, status=status.HTTP_400_BAD_REQUEST)

        road = road_network.truck_route(points)
        if road:
            return Response({'on_roads': True, 'shape': road['shape'], 'km': road['km'], 'minutes': road['minutes'],
                             'steps': road.get('steps', [])})
        return Response({'on_roads': False, 'shape': [list(p) for p in points], 'km': None, 'minutes': None})
