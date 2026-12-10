"""Channel-layer group names. One place so publishers and consumers agree."""


def org_fleet(organization_id):
    """Staff of an organization: every vehicle position and alert."""
    return f"org.{organization_id}.fleet"


def user(user_id):
    """One person's own notifications."""
    return f"user.{user_id}"


def tracking(tracking_code):
    """Anyone following a shipment's public tracking page."""
    return f"track.{tracking_code.upper()}"
