# Logistics Transportation System

End-to-end logistics platform: orders, dispatch, trips with proof of delivery, multi-stop route
planning, fleet & compliance, live tracking, and a public customer tracking page. Multi-tenant:
every record belongs to an organization, and each member has a role in it.

```
logistics-transport-system/
├── backend/    Django + DRF API (Postgres, Celery + Redis for background jobs)
└── frontend/   React + Vite dashboard
```

## Backend

```bash
cd backend
python3 -m venv venv && source venv/bin/activate   # venv\Scripts\activate on Windows
pip install -r requirements.txt
cp .env.example .env                               # then edit DATABASE_URL, SECRET_KEY, ...
python manage.py migrate
python manage.py createsuperuser
python manage.py runserver
```

API: `http://127.0.0.1:8000/api/` · Admin: `http://127.0.0.1:8000/admin/`

Background jobs (notification emails/SMS, retries, daily digest, document expiry, fleet compliance
reminders) need Redis plus a worker and the scheduler:

```bash
celery -A config worker -l info
celery -A config beat -l info
```

For local work without Redis, set `CELERY_TASK_ALWAYS_EAGER=True` in `.env` so tasks run inline.

### Tests

```bash
python manage.py test
```

Tests run on in-memory SQLite, so they don't need CREATEDB rights on Postgres. Set
`TEST_DATABASE_URL` to run them against Postgres. `organizations/tests.py` hits every read endpoint
as every role and fails on any server error. CI (`.github/workflows/django.yml`) runs the tests, checks
for missing migrations, and builds the frontend.

## Frontend

```bash
cd frontend
npm install
npm run dev
```

Dashboard: `http://localhost:5173`. Copy `.env.example` to `.env` if the API isn't on
`http://127.0.0.1:8000/api`.

## Getting started

1. Sign up on the API (`POST /api/auth/register/`) or create a superuser. Sign-up always creates a
   **new organization** with you as its owner. To join an existing organization, use an invitation
   or ask an owner/admin to add you from **Users**.
2. Add vehicles and drivers under **Fleet**, then customers and shipments under **Shipments**.
3. **Assign driver** on a shipment. This checks availability, license, insurance, vehicle status and
   capacity, then plans a trip with a pickup and a dropoff stop.
4. The driver opens **Trips**, starts the trip, confirms the pickup, and at the dropoff records proof
   of delivery: recipient name, signature, and optional photo. A failed delivery needs a reason. The
   trip completes once every stop is done.
5. Share the customer tracking link (`/track/<code>`, available from the shipment drawer). It needs no
   login and shows status, history and the vehicle's last position, but never prices or contacts.

## Roles

| Role | Can do |
|---|---|
| owner / admin | everything in their organization, manage users and permissions |
| dispatcher | shipments, assignment, trips (incl. cancel), routes, fleet edits, tracking |
| manager | read-only oversight; trips list shows trips on the road |
| driver | own trips/shipments only; start/finish trips, complete stops, report location (with odometer), SOS |
| customer | own shipments only |
| viewer | read-only |

Defaults live in `backend/permissions/defaults.py`. They are seeded automatically for every new
organization and can be customized per organization. To backfill missing rows run
`python manage.py fix_missing_permissions`; it never overwrites customized levels.

## How the pieces fit

- **Status changes** for shipments, trips, drivers and vehicles all go through
  `backend/dispatch/lifecycle.py`, so they stay consistent. Manual status edits from the shipment
  drawer are limited to safe transitions (see `MANUAL_TRANSITIONS` in `orders/views.py`).
- **Route planner** (`/routes`): build multi-stop routes by hand or from shipments, then optimize the
  order. Optimization uses nearest-neighbour plus 2-opt, keeps the first stop fixed, and never puts a
  delivery before its pickup. Distances are straight-line × 1.3, since there is no road-routing
  provider.
- **Driver tools** (dashboard): automatic location sharing every 2 minutes, manual reports with an
  odometer reading (feeds trip distance and driver stats), and an **SOS** button that alerts owners,
  admins, dispatchers and managers immediately.
- **Compliance**: drivers with expired licenses and vehicles with expired insurance or in maintenance
  can't be dispatched. A daily job sends ops staff a summary of anything expiring within 30 days, or
  services due within 7 days.

## One-off scripts

Ad-hoc data scripts live in `backend/scripts/`. Run them from `backend/` with
`python -m scripts.<name>`. They write to whatever database `.env` points at.

## Deployment notes

- Set `DEBUG=False`, a strong `SECRET_KEY`, `ALLOWED_HOSTS`, `CORS_ALLOWED_ORIGINS`, and the
  `SECURE_*` / `*_COOKIE_SECURE` flags.
- Uploaded files (documents, delivery photos) go to `MEDIA_ROOT`. Serve them from your web server
  or object storage in production.
