const mongoose = require('mongoose');
const dotenv = require('dotenv');
const Stripe = require('stripe');
const Plan = require('../models/Plan');
const connectDB = require('../config/database');

// Load env vars
dotenv.config();

// Connect to database
connectDB();

// Initialize Stripe with new API keys
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);

const syncPlansToStripe = async () => {
  try {
    console.log('Starting to sync plans from database to Stripe...');
    console.log('Using Stripe Secret Key:', process.env.STRIPE_SECRET_KEY ? '✓ Configured' : '✗ Missing');

    // Fetch all active plans from database
    const plans = await Plan.find({ isActive: true }).sort({ sortOrder: 1, createdAt: 1 });

    if (plans.length === 0) {
      console.log('No active plans found in database.');
      process.exit(0);
    }

    console.log(`Found ${plans.length} active plan(s) in database.\n`);

    for (const plan of plans) {
      console.log(`\n--- Processing Plan: ${plan.displayName} (${plan.name}) ---`);
      console.log(`Price: $${plan.price}/${plan.billingCycle}`);
      console.log(`Current Stripe Product ID: ${plan.stripeProductId || 'None'}`);
      console.log(`Current Stripe Price ID: ${plan.stripePriceId || 'None'}`);

      try {
        // Check if Stripe product exists
        let stripeProduct = null;
        let stripePrice = null;

        if (plan.stripeProductId) {
          try {
            stripeProduct = await stripe.products.retrieve(plan.stripeProductId);
            console.log(`✓ Found existing Stripe product: ${stripeProduct.id}`);
          } catch (error) {
            if (error.code === 'resource_missing') {
              console.log(`✗ Stripe product not found, will create new one`);
              plan.stripeProductId = null;
            } else {
              throw error;
            }
          }
        }

        // If product doesn't exist, create it
        if (!stripeProduct) {
          console.log('Creating new Stripe product...');
          stripeProduct = await stripe.products.create({
            name: plan.displayName,
            description: plan.description || `${plan.displayName} - ${plan.billingCycle} subscription`,
            metadata: {
              planName: plan.name,
              billingCycle: plan.billingCycle,
              dbPlanId: plan._id.toString(),
            },
          });
          console.log(`✓ Created Stripe product: ${stripeProduct.id}`);
          plan.stripeProductId = stripeProduct.id;
        } else {
          // Update existing product if details changed
          const needsUpdate = 
            stripeProduct.name !== plan.displayName ||
            stripeProduct.description !== (plan.description || `${plan.displayName} - ${plan.billingCycle} subscription`);

          if (needsUpdate) {
            console.log('Updating Stripe product...');
            stripeProduct = await stripe.products.update(plan.stripeProductId, {
              name: plan.displayName,
              description: plan.description || `${plan.displayName} - ${plan.billingCycle} subscription`,
              metadata: {
                planName: plan.name,
                billingCycle: plan.billingCycle,
                dbPlanId: plan._id.toString(),
              },
            });
            console.log(`✓ Updated Stripe product`);
          }
        }

        // Check if Stripe price exists and matches current plan
        if (plan.stripePriceId) {
          try {
            stripePrice = await stripe.prices.retrieve(plan.stripePriceId);
            const priceAmount = stripePrice.unit_amount / 100;
            const priceInterval = stripePrice.recurring?.interval === 'month' ? 'monthly' : 'yearly';

            // Check if price matches current plan
            if (priceAmount === plan.price && priceInterval === plan.billingCycle) {
              console.log(`✓ Existing Stripe price matches plan: ${stripePrice.id}`);
            } else {
              console.log(`✗ Price mismatch - creating new price`);
              // Deactivate old price
              try {
                await stripe.prices.update(plan.stripePriceId, { active: false });
                console.log(`✓ Deactivated old price`);
              } catch (err) {
                console.log(`⚠ Could not deactivate old price: ${err.message}`);
              }
              plan.stripePriceId = null;
            }
          } catch (error) {
            if (error.code === 'resource_missing') {
              console.log(`✗ Stripe price not found, will create new one`);
              plan.stripePriceId = null;
            } else {
              throw error;
            }
          }
        }

        // If price doesn't exist or doesn't match, create new one
        if (!stripePrice || !plan.stripePriceId) {
          console.log('Creating new Stripe price...');
          stripePrice = await stripe.prices.create({
            product: stripeProduct.id,
            unit_amount: Math.round(plan.price * 100), // Convert to cents
            currency: (plan.currency || 'USD').toLowerCase(),
            recurring: {
              interval: plan.billingCycle === 'monthly' ? 'month' : 'year',
            },
            metadata: {
              planName: plan.name,
              billingCycle: plan.billingCycle,
              dbPlanId: plan._id.toString(),
            },
          });
          console.log(`✓ Created Stripe price: ${stripePrice.id}`);
          plan.stripePriceId = stripePrice.id;
        }

        // Save updated plan with Stripe IDs
        await plan.save();
        console.log(`✓ Plan synced successfully: ${plan.displayName}`);
        console.log(`  Product ID: ${plan.stripeProductId}`);
        console.log(`  Price ID: ${plan.stripePriceId}`);

      } catch (error) {
        console.error(`✗ Error syncing plan ${plan.displayName}:`, error.message);
        if (error.type === 'StripeInvalidRequestError') {
          console.error(`  Stripe Error Details:`, error.message);
        }
        // Continue with next plan
      }
    }

    console.log('\n=== Sync Summary ===');
    const syncedPlans = await Plan.find({ 
      isActive: true, 
      stripeProductId: { $ne: null },
      stripePriceId: { $ne: null }
    });
    console.log(`Successfully synced: ${syncedPlans.length}/${plans.length} plans`);
    
    console.log('\n✓ Plans sync completed!');
    process.exit(0);
  } catch (error) {
    console.error('Error syncing plans:', error);
    process.exit(1);
  }
};

// Run the sync
syncPlansToStripe();

