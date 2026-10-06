from django.db import migrations


def backfill(apps, schema_editor):
    """Trips created before org scoping have organization=NULL, which made them visible
    to every tenant. Adopt the organization of the trip's driver."""
    Trip = apps.get_model('dispatch', 'Trip')
    for trip in Trip.objects.filter(organization__isnull=True).select_related('driver'):
        if trip.driver.organization_id:
            trip.organization_id = trip.driver.organization_id
            trip.save(update_fields=['organization'])


class Migration(migrations.Migration):

    dependencies = [
        ('dispatch', '0005_alter_trip_actual_start'),
        ('fleet', '0003_vehicledocument_vehicleinspection_and_more'),
    ]

    operations = [
        migrations.RunPython(backfill, migrations.RunPython.noop),
    ]
