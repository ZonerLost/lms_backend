const mongoose = require('mongoose');
const dotenv = require('dotenv');
const Stripe = require('stripe');
const Plan = require('../models/Plan');
const connectDB = require('../config/database');

// Load env vars
dotenv.config();

// Connect to database
connectDB();

// Initialize Stripe
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);

const plans = [
  {
    name: 'basic',
    displayName: 'Basic Plan',
    price: 19.99,
    billingCycle: 'monthly',
    currency: 'USD',
    description: 'Basic subscription plan',
    features: ['Basic features', 'Monthly billing'],
    sortOrder: 1,
  },
  {
    name: 'standard',
    displayName: 'Standard Plan',
    price: 49.99,
    billingCycle: 'monthly',
    currency: 'USD',
    description: 'Standard subscription plan',
    features: ['Standard features', 'Monthly billing'],
    sortOrder: 2,
  },
  {
    name: 'premium',
    displayName: 'Premium Plan',
    price: 99.99,
    billingCycle: 'monthly',
    currency: 'USD',
    description: 'Premium subscription plan',
    features: ['Premium features', 'Monthly billing'],
    sortOrder: 3,
  },
];

const seedPlans = async () => {
  try {
    console.log('Starting to seed plans...');

    for (const planData of plans) {
      // Check if plan already exists in DB
      let plan = await Plan.findOne({ 
        name: planData.name, 
        billingCycle: planData.billingCycle 
      });

      if (plan) {
        console.log(`Plan ${planData.name} already exists, updating...`);
        
        // Update existing plan
        plan.displayName = planData.displayName;
        plan.price = planData.price;
        plan.description = planData.description;
        plan.features = planData.features;
        plan.sortOrder = planData.sortOrder;
        plan.isActive = true;

        // Update or create Stripe product and price
        if (plan.stripeProductId) {
          try {
            // Update existing Stripe product
            await stripe.products.update(plan.stripeProductId, {
              name: planData.displayName,
              description: planData.description,
            });

            // Deactivate old price if exists
            if (plan.stripePriceId) {
              try {
                await stripe.prices.update(plan.stripePriceId, { active: false });
              } catch (err) {
                console.log(`Could not deactivate old price: ${err.message}`);
              }
            }

            // Create new price
            const stripePrice = await stripe.prices.create({
              product: plan.stripeProductId,
              unit_amount: Math.round(planData.price * 100), // Convert to cents
              currency: planData.currency.toLowerCase(),
              recurring: {
                interval: planData.billingCycle === 'monthly' ? 'month' : 'year',
              },
            });

            plan.stripePriceId = stripePrice.id;
            console.log(`Updated Stripe price for ${planData.name}: ${stripePrice.id}`);
          } catch (stripeError) {
            console.error(`Error updating Stripe product for ${planData.name}:`, stripeError.message);
          }
        } else {
          // Create new Stripe product and price
          try {
            const stripeProduct = await stripe.products.create({
              name: planData.displayName,
              description: planData.description,
            });

            const stripePrice = await stripe.prices.create({
              product: stripeProduct.id,
              unit_amount: Math.round(planData.price * 100), // Convert to cents
              currency: planData.currency.toLowerCase(),
              recurring: {
                interval: planData.billingCycle === 'monthly' ? 'month' : 'year',
              },
            });

            plan.stripeProductId = stripeProduct.id;
            plan.stripePriceId = stripePrice.id;
            console.log(`Created Stripe product and price for ${planData.name}`);
          } catch (stripeError) {
            console.error(`Error creating Stripe product for ${planData.name}:`, stripeError.message);
          }
        }

        await plan.save();
        console.log(`Updated plan: ${planData.name}`);
      } else {
        // Create new plan
        console.log(`Creating new plan: ${planData.name}`);

        // Create Stripe product and price
        let stripeProductId = null;
        let stripePriceId = null;

        try {
          const stripeProduct = await stripe.products.create({
            name: planData.displayName,
            description: planData.description,
          });

          const stripePrice = await stripe.prices.create({
            product: stripeProduct.id,
            unit_amount: Math.round(planData.price * 100), // Convert to cents
            currency: planData.currency.toLowerCase(),
            recurring: {
              interval: planData.billingCycle === 'monthly' ? 'month' : 'year',
            },
          });

          stripeProductId = stripeProduct.id;
          stripePriceId = stripePrice.id;
          console.log(`Created Stripe product and price for ${planData.name}`);
        } catch (stripeError) {
          console.error(`Error creating Stripe product for ${planData.name}:`, stripeError.message);
        }

        // Create plan in database
        plan = await Plan.create({
          ...planData,
          stripeProductId,
          stripePriceId,
        });

        console.log(`Created plan: ${planData.name}`);
      }
    }

    console.log('Plans seeded successfully!');
    process.exit(0);
  } catch (error) {
    console.error('Error seeding plans:', error);
    process.exit(1);
  }
};

// Run the seeder
seedPlans();

