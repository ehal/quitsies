# Trip Budget Planner

A shared-expense tracker for group trips. Configure a trip — its participants, who pays for whom, and the currency — then log shared expenses (restaurants, groceries, excursions). The app splits each expense only across the people who actually took part, rolls shares up to each person's responsible payer, nets the balances pairwise, and shows **who owes whom and how much** — no manual receipt math.

**Live demo:** https://app.quitsies.com

## Features

- Trip ("epoch") configuration: participants, payer structure, currency — never hardcoded
- Expense logging with **partial participation** (only those who took part pay)
- Separate splits (e.g. alcohol: drinkers ≠ eaters) and multi-payer expenses
- Pairwise-netted balances: a clear «who owes whom, how much» settlement view
- Immutable audit log for expenses (soft-delete only, with actor + reason)
- JWT cookie auth (register / login / logout), rate-limited auth endpoints
- Mobile-responsive React SPA; Telegram bot planned as the next surface

## Quick start (Docker)

```bash
cp .env.example .env        # fill in SECRET_KEY and DB credentials
docker compose up --build
```

- Frontend: http://localhost:5173
- API: http://localhost:8000 (Swagger UI at `/api/schema/swagger-ui/`)

## How to use

1. **Sign up / log in** (e-mail + password).
2. **Create a trip**: name, currency, participants, and who pays for whom (e.g. one spouse pays for a couple).
3. **Add expenses**: amount, payer, category, and exactly who participated. Splits are computed automatically.
4. **Check the balances page**: see who owes whom and how much, already netted pairwise.
5. **Record a settlement** when someone pays back — balances update accordingly.

## Tech stack

- Backend: Python 3.13, Django 5.2 LTS, Django REST Framework, PostgreSQL 16 (money as `numeric`, ledger invariants as `CHECK` constraints)
- Auth: dj-rest-auth + django-allauth + SimpleJWT (httpOnly cookie flow)
- Frontend: React 19, TypeScript, Vite
- DevOps: Docker Compose, Caddy (prod reverse proxy + TLS)

## Development

```bash
# backend tests (full coverage of the money-math scenarios)
docker compose exec web pytest

# frontend tests
docker compose exec frontend npm test
```

## License

[Apache License 2.0](LICENSE) — free to use, modify and distribute, including commercially, with an explicit patent grant.
