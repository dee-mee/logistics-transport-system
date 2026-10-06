from celery import shared_task


@shared_task
def check_fleet_compliance():
    """Daily: send each organization's ops staff one summary of expiring licenses,
    insurance and service dates."""
    from notifications.models import Notification
    from notifications.services import notify_organization
    from organizations.models import Organization
    from .compliance import upcoming_issues

    notified = 0
    for org in Organization.objects.all():
        issues = upcoming_issues(org)
        if not issues:
            continue
        notify_organization(
            org,
            Notification.NotificationType.MAINTENANCE_DUE,
            title=f"Fleet compliance: {len(issues)} item(s) need attention",
            message="\n".join(issues),
        )
        notified += 1
    return f"Sent compliance summaries to {notified} organization(s)"
