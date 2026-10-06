from django.db import migrations


def backfill(apps, schema_editor):
    from permissions.defaults import ensure_role_permissions

    Organization = apps.get_model('organizations', 'Organization')
    RolePermission = apps.get_model('permissions', 'RolePermission')
    for org in Organization.objects.all():
        ensure_role_permissions(org, model=RolePermission)


class Migration(migrations.Migration):

    dependencies = [
        ('permissions', '0004_update_customer_fuel_permissions'),
        ('organizations', '0003_alter_organizationsettings_organization'),
    ]

    operations = [
        migrations.RunPython(backfill, migrations.RunPython.noop),
    ]
