# Sync Plans to Stripe Script

This script reads all active plans from your database and creates/updates them in your Stripe dashboard using your configured API keys.

## Prerequisites

1. Make sure your `.env` file contains:
   ```env
   STRIPE_SECRET_KEY=sk_test_51SyBTuE2ibmLyTIudNmvZe1w8nuA25Tb42sfxDzfs5HiA4lkgCvW0DPAqRN8IZPkhSdvJCqxfeXKngaxinXYCM0d00PZlymaTt
   STRIPE_PUBLISHABLE_KEY=pk_test_51SyBTuE2ibmLyTIu4cWdiax1FWTF3JhPljgDQJ8L6QoQVqDKliplFml51S9Oy7nF2C4Ungi3QFef0VzdeNftoLS0008cuFfnBM
   MONGODB_URI=your_mongodb_connection_string
   ```

2. Ensure you have active plans in your `plans` collection in MongoDB.

## How to Run

### Local Development
```bash
cd backend
node scripts/syncPlansToStripe.js
```

### Production (Render/Server)
```bash
# SSH into your server or use Render's shell
cd backend
node scripts/syncPlansToStripe.js
```

## What the Script Does

1. **Fetches all active plans** from your database
2. **Checks if Stripe products exist** for each plan
3. **Creates new Stripe products** if they don't exist
4. **Updates existing products** if details have changed
5. **Creates/updates Stripe prices** for each plan
6. **Saves Stripe IDs** back to your database plans

## Output

The script will show:
- Which plans are being processed
- Whether products/prices are created or updated
- Stripe Product IDs and Price IDs
- Any errors encountered

## Notes

- The script is **idempotent** - you can run it multiple times safely
- If a Stripe product/price already exists, it will be updated
- If prices don't match, old prices are deactivated and new ones are created
- All plans must have: `name`, `displayName`, `price`, `billingCycle`, and `currency`

## Troubleshooting

- **"Stripe product not found"**: The script will create a new one
- **"Price mismatch"**: Old price will be deactivated, new price created
- **"Error syncing plan"**: Check your Stripe API key permissions and plan data

