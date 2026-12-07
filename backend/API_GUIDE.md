# LedgerGuard — Frontend API Guide

**Base URL:** `http://localhost:3000`  
**Frontend URL:** `http://localhost:5173`

### Important Rules
- **Money:** All amounts are in smallest units (`amountMinor`, e.g. `10000` = `100.00`). Divide by `100` to show on UI.
- **Tenant / Org ID:** Never send `tenantId` manually for data queries. The backend reads it from the user's token.
- **Auth Header:** For every protected API, send:
  ```text
  Authorization: Bearer <accessToken>
  ```

---

## Response Format

Every API returns:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "...",
  "data": {}
}
```

---

## 1. Auth (`Login.tsx`)

### Register
`POST /api/v1/users/register`

```json
{
  "fullName": "Alex Morgan",
  "email": "user@acme.com",
  "password": "Password123!",
  "orgName": "Acme Corp"
}
```

### Login
`POST /api/v1/users/login`

```json
{
  "email": "user@acme.com",
  "password": "Password123!"
}
```
Response gives `data.user`, `data.accessToken`, and `data.refreshToken`.

### Get Logged-in User *(Protected)*
`GET /api/v1/users/me`

### Refresh Token *(When you get 401)*
`POST /api/v1/users/refresh-token`

```json
{
  "refreshToken": "<refreshToken>"
}
```

### Logout *(Protected)*
`POST /api/v1/users/logout`

---

## 2. Dashboard (`Dashboard.tsx`)

### Overview KPIs & Chart Data *(Protected)*
`GET /api/v1/analytics/overview?range=30D`

`range` can be `7D`, `30D`, or `90D`.

Response `data`:
```json
{
  "range": "30D",
  "kpis": {
    "totalRevenueMinor": 25000,
    "successfulPayments": 12,
    "failedPayments": 1,
    "pendingPayments": 2,
    "activeOrganizations": 1,
    "totalBalanceMinor": 50000,
    "activeAccounts": 2
  },
  "revenueSeries": [
    {
      "date": "2026-12-07",
      "revenueMinor": 5000,
      "transactions": 3
    }
  ]
}
```

---

## 3. Transactions (`Transactions.tsx`)

### List Transactions *(Protected)*
`GET /api/v1/transactions`

Optional query params:
- `status` (`completed`, `pending`, `failed`)
- `type` (`charge`, `credit`, `refund`)
- `search` (search text)
- `from` & `to` (dates like `2026-12-01`)
- `page` & `limit`

Response `data`:
- `transactions`: list of transactions
- `pagination`: `page`, `limit`, `total`, `totalPages`
- `summary`: `totalTransactions`, `successfulVolumeMinor`, `successRate`

### Download CSV *(Protected)*
`GET /api/v1/transactions/export`

Accepts the same query params above and downloads a `.csv` file.

---

## 4. Billing & Invoices (`Billing.tsx`)

### List Invoices *(Protected)*
`GET /api/v1/invoices?tab=all`

`tab` options: `all`, `paid`, `pending`, `overdue`.

Response `data`:
- `invoices`: list of invoices
- `summary`: `totalInvoices`, `totalAmountMinor`, `paidCount`, `pendingCount`, `overdueCount`, `outstandingAmountMinor`

### Create Invoice *(Protected)*
`POST /api/v1/invoices`

```json
{
  "accountId": "<accountId>",
  "companyName": "Acme Corp",
  "amountMinor": 5000,
  "dueDate": "2026-12-31"
}
```

### Pay Invoice *(Protected)*
`POST /api/v1/invoices/<invoiceId>/pay`

---

## 5. Organizations (`Organizations.tsx`)

### List Organizations *(Protected)*
`GET /api/v1/tenants`

### Get Current Organization *(Protected)*
`GET /api/v1/tenants/current`

### Update Current Organization *(Protected)*
`PATCH /api/v1/tenants/current`

```json
{
  "name": "Acme Corp",
  "email": "finance@acme.com",
  "plan": "Enterprise"
}
```
(`plan`: `"Starter"`, `"Business"`, or `"Enterprise"`)

### Create Organization *(Admin only)*
`POST /api/v1/tenants`

```json
{
  "tenantId": "globex-ltd",
  "name": "Globex Ltd",
  "email": "billing@globex.io",
  "plan": "Business"
}
```

### Suspend / Activate Organization *(Admin only)*
`PATCH /api/v1/tenants/<tenantId>/status`

```json
{
  "status": "suspended"
}
```
(`status`: `"active"` or `"suspended"`)

---

## 6. Billing Accounts & Payments

### List Accounts *(Protected)*
`GET /api/v1/accounts`

### Create Account *(Protected)*
`POST /api/v1/accounts`

```json
{
  "name": "Primary Wallet",
  "currency": "INR",
  "balanceMinor": 10000
}
```

### Charge / Credit / Refund *(Protected)*
- Charge: `POST /api/v1/payments/charge`
- Credit: `POST /api/v1/payments/credit`
- Refund: `POST /api/v1/payments/refund`

```json
{
  "eventId": "unique-id-123",
  "accountId": "<accountId>",
  "amountMinor": 2000,
  "description": "Monthly plan"
}
```
*(Generate a unique `eventId` per payment attempt, e.g. `crypto.randomUUID()`.)*

---

## 7. Security (`Security.tsx`)

### Security Status *(Protected)*
`GET /api/v1/security/status`

### Activity Logs *(Protected)*
`GET /api/v1/security/activity`

### Update Security Toggles *(Protected)*
`PATCH /api/v1/security/settings`

```json
{
  "requireRsaSignature": false,
  "idempotencyEnabled": true,
  "rateLimitEnabled": true
}
```

### API Keys *(Protected)*
- List keys: `GET /api/v1/security/api-keys`
- Create key: `POST /api/v1/security/api-keys` with `{ "label": "My Key" }`
- Revoke key: `PATCH /api/v1/security/api-keys/<keyId>/revoke`

---

## Common Error Codes

- `401` — Not logged in or token expired (redirect to `/login` or refresh token)
- `402` — Not enough balance
- `403` — Organization suspended or admin-only route
- `404` — Record not found
- `429` / `503` — Too many requests or busy, try again
