from rest_framework import serializers
from django.contrib.auth import get_user_model
from rest_framework_simplejwt.serializers import TokenObtainPairSerializer
from organizations.models import Organization, OrganizationUser, OrganizationSettings
import uuid

User = get_user_model()


class UserSerializer(serializers.ModelSerializer):
    password = serializers.CharField(write_only=True, required=False, style={'input_type': 'password'})
    organization_id = serializers.UUIDField(write_only=True, required=False, allow_null=True)
    organization_role = serializers.CharField(write_only=True, required=False, allow_null=True)
    current_organization_name = serializers.CharField(source='current_organization.name', read_only=True, allow_null=True)
    current_organization_id = serializers.UUIDField(source='current_organization.id', read_only=True, allow_null=True)
    current_organization_role = serializers.SerializerMethodField()
    
    class Meta:
        model = User
        fields = ['id', 'username', 'email', 'first_name', 'last_name', 'role', 'phone_number', 'is_superuser', 'is_staff', 'is_active', 'password', 'last_login', 'organization_id', 'organization_role', 'current_organization_name', 'current_organization_id', 'current_organization_role']
        read_only_fields = ['id', 'is_superuser', 'is_staff', 'is_active', 'last_login', 'current_organization_name', 'current_organization_id', 'current_organization_role']
    
    def get_current_organization_role(self, obj):
        if obj.current_organization_id:
            return (
                OrganizationUser.objects.filter(organization_id=obj.current_organization_id, user=obj)
                .values_list('role', flat=True)
                .first()
            )
        return None

    # --- privilege checks -------------------------------------------------

    def _requester(self):
        request = self.context.get('request')
        return getattr(request, 'user', None)

    def _requester_role(self, organization):
        user = self._requester()
        if user is None or not user.is_authenticated:
            return None
        return (
            OrganizationUser.objects.filter(organization=organization, user=user)
            .values_list('role', flat=True)
            .first()
        )

    def _resolve_membership(self, organization_id, organization_role):
        """Validate that the requester may put a user into `organization_id` with
        `organization_role`. Returns (organization, role) or (None, None)."""
        requester = self._requester()
        if requester is None:
            # Internal use (scripts, management commands)
            organization = Organization.objects.filter(id=organization_id).first() if organization_id else None
            return organization, ROLE_ALIASES.get(organization_role, OrganizationUser.Role.VIEWER)

        organization = None
        if organization_id:
            organization = Organization.objects.filter(id=organization_id).first()
            if organization is None:
                raise serializers.ValidationError({'organization_id': 'Organization not found'})
        elif organization_role:
            organization = requester.current_organization
        if organization is None:
            return None, None

        role = ROLE_ALIASES.get(organization_role or 'viewer')
        if role is None:
            raise serializers.ValidationError({'organization_role': f"Unknown role '{organization_role}'"})

        if requester.is_superuser:
            return organization, role
        requester_role = self._requester_role(organization)
        if requester_role not in (OrganizationUser.Role.OWNER, OrganizationUser.Role.ADMIN):
            raise serializers.ValidationError(
                {'organization_id': 'Only owners and admins of that organization can manage its members'}
            )
        if role == OrganizationUser.Role.OWNER and requester_role != OrganizationUser.Role.OWNER:
            raise serializers.ValidationError({'organization_role': 'Only an owner can grant the owner role'})
        return organization, role

    def validate(self, attrs):
        requester = self._requester()
        if requester is not None and not requester.is_superuser and self.instance is not None \
                and self.instance.pk == requester.pk and 'role' in attrs and attrs['role'] != self.instance.role:
            raise serializers.ValidationError({'role': 'You cannot change your own role'})
        return attrs

    def create(self, validated_data):
        password = validated_data.pop('password', None)
        organization_id = validated_data.pop('organization_id', None)
        organization_role = validated_data.pop('organization_role', None)

        organization, role = self._resolve_membership(organization_id, organization_role)
        if role:
            validated_data['role'] = USER_ROLE_FOR_ORG_ROLE.get(role, validated_data.get('role', 'customer'))
        user = User.objects.create_user(**validated_data, password=password)
        if organization:
            _apply_membership(user, organization, role)
        return user

    def update(self, instance, validated_data):
        password = validated_data.pop('password', None)
        organization_id = validated_data.pop('organization_id', None)
        organization_role = validated_data.pop('organization_role', None)

        organization, role = None, None
        if organization_id or organization_role:
            requester = self._requester()
            if requester is not None and requester.pk == instance.pk and not requester.is_superuser:
                raise serializers.ValidationError({'organization_role': 'You cannot change your own membership'})
            organization, role = self._resolve_membership(organization_id, organization_role)

        for attr, value in validated_data.items():
            setattr(instance, attr, value)
        if password:
            instance.set_password(password)
        if role:
            instance.role = USER_ROLE_FOR_ORG_ROLE.get(role, instance.role)
        instance.save()

        if organization:
            _apply_membership(instance, organization, role)
        return instance


ROLE_ALIASES = {
    'owner': OrganizationUser.Role.OWNER,
    'admin': OrganizationUser.Role.ADMIN,
    'manager': OrganizationUser.Role.MANAGER,
    'dispatcher': OrganizationUser.Role.DISPATCHER,
    'driver': OrganizationUser.Role.DRIVER,
    'customer': OrganizationUser.Role.CUSTOMER,
    'viewer': OrganizationUser.Role.VIEWER,
    'member': OrganizationUser.Role.VIEWER,
}

# User.role mirrors the organization role so older code paths that read it agree
USER_ROLE_FOR_ORG_ROLE = {
    OrganizationUser.Role.OWNER: 'admin',
    OrganizationUser.Role.ADMIN: 'admin',
    OrganizationUser.Role.MANAGER: 'manager',
    OrganizationUser.Role.DISPATCHER: 'dispatcher',
    OrganizationUser.Role.DRIVER: 'driver',
    OrganizationUser.Role.CUSTOMER: 'customer',
    OrganizationUser.Role.VIEWER: 'viewer',
}


def _apply_membership(user, organization, role):
    """Create/update the user's membership and the profile record the role needs."""
    from datetime import timedelta
    from django.utils import timezone

    org_user, created = OrganizationUser.objects.get_or_create(
        organization=organization, user=user, defaults={'role': role}
    )
    if not created and org_user.role != role:
        org_user.role = role
        org_user.save(update_fields=['role'])

    if user.current_organization_id != organization.id:
        user.current_organization = organization
        user.save(update_fields=['current_organization'])

    if role == OrganizationUser.Role.DRIVER:
        from fleet.models import Driver
        driver, _ = Driver.objects.get_or_create(
            user=user,
            defaults={
                'organization': organization,
                'license_number': f'TEMP-{user.username.upper()}',
                'license_type': 'commercial',
                'license_expiry': timezone.localdate() + timedelta(days=365),
                'phone_number': user.phone_number,
            },
        )
        if driver.organization_id is None:
            driver.organization = organization
            driver.save(update_fields=['organization'])
    elif role == OrganizationUser.Role.CUSTOMER:
        from orders.models import Customer
        customer, _ = Customer.objects.get_or_create(
            user=user,
            defaults={
                'organization': organization,
                'contact_name': user.get_full_name() or user.username,
                'contact_phone': user.phone_number or '',
                'contact_email': user.email,
            },
        )
        if customer.organization_id is None:
            customer.organization = organization
            customer.save(update_fields=['organization'])


class RegisterSerializer(serializers.ModelSerializer):
    """Public sign-up. Always creates a new organization owned by the new user;
    joining an existing organization happens through an invitation."""
    password = serializers.CharField(write_only=True, required=True, min_length=8, style={'input_type': 'password'})
    password_confirm = serializers.CharField(write_only=True, required=False, style={'input_type': 'password'})
    organization_name = serializers.CharField(write_only=True, required=False, allow_blank=True, max_length=200)

    class Meta:
        model = User
        fields = ['username', 'email', 'password', 'password_confirm', 'first_name', 'last_name', 'phone_number', 'organization_name']

    def validate(self, attrs):
        if 'password_confirm' in attrs and attrs['password'] != attrs['password_confirm']:
            raise serializers.ValidationError({"password": "Password fields didn't match."})
        return attrs

    def create(self, validated_data):
        validated_data.pop('password_confirm', None)
        org_name = (validated_data.pop('organization_name', '') or '').strip()

        user = User.objects.create_user(**validated_data, role='admin')
        organization = Organization.objects.create(
            name=org_name or f"{user.username}'s Organization",
            slug=f"{user.username}-{str(uuid.uuid4())[:8]}",
            email=user.email,
            phone=user.phone_number or '',
        )
        OrganizationUser.objects.create(organization=organization, user=user, role=OrganizationUser.Role.OWNER)
        user.current_organization = organization
        user.save(update_fields=['current_organization'])
        OrganizationSettings.objects.get_or_create(organization=organization)
        return user


class CustomTokenObtainPairSerializer(TokenObtainPairSerializer):
    @classmethod
    def get_token(cls, user):
        token = super().get_token(user)
        # Add custom claims
        token['username'] = user.username
        token['role'] = user.role
        return token

    def validate(self, attrs):
        data = super().validate(attrs)
        # Add user data to response
        data['user'] = UserSerializer(self.user).data
        return data