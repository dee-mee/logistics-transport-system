"""Default module access for each organization role.

Seeded for every organization when it's created (see signals.py) and backfilled by
`manage.py fix_missing_permissions`. Seeding never overwrites a level an admin has
customized; it only fills in missing rows.
"""
from django.db import transaction

MODULES = ('dashboard', 'vehicles', 'dispatch', 'orders', 'tracking', 'routes', 'fuel', 'reports', 'settings')

_ALL_FULL = {m: 'full' for m in MODULES}

DEFAULT_ROLE_PERMISSIONS = {
    'owner': _ALL_FULL,
    'admin': _ALL_FULL,
    'manager': {
        'dashboard': 'view', 'vehicles': 'view', 'dispatch': 'view', 'orders': 'view',
        'tracking': 'view', 'routes': 'view', 'fuel': 'view', 'reports': 'view', 'settings': 'none',
    },
    'dispatcher': {
        'dashboard': 'view', 'vehicles': 'edit', 'dispatch': 'full', 'orders': 'edit',
        'tracking': 'edit', 'routes': 'edit', 'fuel': 'view', 'reports': 'view', 'settings': 'view',
    },
    'driver': {
        'dashboard': 'view', 'vehicles': 'view', 'dispatch': 'view', 'orders': 'view',
        'tracking': 'edit', 'routes': 'view', 'fuel': 'edit', 'reports': 'none', 'settings': 'none',
    },
    'customer': {
        'dashboard': 'view', 'vehicles': 'none', 'dispatch': 'none', 'orders': 'view',
        'tracking': 'view', 'routes': 'none', 'fuel': 'view', 'reports': 'none', 'settings': 'none',
    },
    'viewer': {
        'dashboard': 'view', 'vehicles': 'view', 'dispatch': 'view', 'orders': 'view',
        'tracking': 'view', 'routes': 'view', 'fuel': 'view', 'reports': 'view', 'settings': 'none',
    },
}


@transaction.atomic
def ensure_role_permissions(organization, model=None):
    """Create any missing RolePermission rows for `organization`. Returns how many were created."""
    if model is None:
        from .models import RolePermission as model
    existing = set(model.objects.filter(organization=organization).values_list('role', 'module'))
    missing = [
        model(organization=organization, role=role, module=module, access_level=level)
        for role, modules in DEFAULT_ROLE_PERMISSIONS.items()
        for module, level in modules.items()
        if (role, module) not in existing
    ]
    model.objects.bulk_create(missing)
    return len(missing)
