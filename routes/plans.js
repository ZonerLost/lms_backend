const express = require('express');
const router = express.Router();
const { protect } = require('../middleware/auth');
const Plan = require('../models/Plan');
const Stripe = require('stripe');

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);

// @route   GET /api/plans
// @desc    Get all plans
// @access  Public (or Private if needed)
router.get('/', async (req, res) => {
  try {
    const { active } = req.query;
    const query = {};
    
    if (active === 'true') {
      query.isActive = true;
    }

    const plans = await Plan.find(query).sort({ sortOrder: 1, createdAt: 1 });

    res.json({
      success: true,
      count: plans.length,
      data: plans,
    });
  } catch (error) {
    console.error('Error fetching plans:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch plans',
      error: error.message,
    });
  }
});

// @route   GET /api/plans/:id
// @desc    Get single plan
// @access  Public
router.get('/:id', async (req, res) => {
  try {
    const plan = await Plan.findById(req.params.id);

    if (!plan) {
      return res.status(404).json({
        success: false,
        message: 'Plan not found',
      });
    }

    res.json({
      success: true,
      data: plan,
    });
  } catch (error) {
    console.error('Error fetching plan:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch plan',
      error: error.message,
    });
  }
});

// @route   POST /api/plans
// @desc    Create a new plan
// @access  Private (Superadmin only)
router.post('/', protect, async (req, res) => {
  try {
    // Check if user is superadmin
    if (req.user.role !== 'superadmin') {
      return res.status(403).json({
        success: false,
        message: 'Not authorized. Only superadmin can create plans.',
      });
    }

    const { name, displayName, price, billingCycle, currency, description, features, sortOrder } = req.body;

    // Validation
    if (!name || !displayName || !price || !billingCycle) {
      return res.status(400).json({
        success: false,
        message: 'Please provide name, displayName, price, and billingCycle',
      });
    }

    // Check if plan already exists
    const existingPlan = await Plan.findOne({ name, billingCycle });
    if (existingPlan) {
      return res.status(400).json({
        success: false,
        message: 'Plan with this name and billing cycle already exists',
      });
    }

    // Create Stripe product and price
    let stripeProductId = null;
    let stripePriceId = null;

    try {
      const stripeProduct = await stripe.products.create({
        name: displayName,
        description: description || '',
      });

      const stripePrice = await stripe.prices.create({
        product: stripeProduct.id,
        unit_amount: Math.round(price * 100), // Convert to cents
        currency: (currency || 'USD').toLowerCase(),
        recurring: {
          interval: billingCycle === 'monthly' ? 'month' : 'year',
        },
      });

      stripeProductId = stripeProduct.id;
      stripePriceId = stripePrice.id;
    } catch (stripeError) {
      console.error('Error creating Stripe product:', stripeError);
      return res.status(500).json({
        success: false,
        message: 'Failed to create Stripe product',
        error: stripeError.message,
      });
    }

    // Create plan in database
    const plan = await Plan.create({
      name,
      displayName,
      price,
      billingCycle,
      currency: currency || 'USD',
      description,
      features: features || [],
      sortOrder: sortOrder || 0,
      stripeProductId,
      stripePriceId,
      isActive: true,
    });

    res.status(201).json({
      success: true,
      message: 'Plan created successfully',
      data: plan,
    });
  } catch (error) {
    console.error('Error creating plan:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to create plan',
      error: error.message,
    });
  }
});

// @route   PUT /api/plans/:id
// @desc    Update a plan
// @access  Private (Superadmin only)
router.put('/:id', protect, async (req, res) => {
  try {
    // Check if user is superadmin
    if (req.user.role !== 'superadmin') {
      return res.status(403).json({
        success: false,
        message: 'Not authorized. Only superadmin can update plans.',
      });
    }

    const { displayName, price, description, features, sortOrder, isActive } = req.body;

    const plan = await Plan.findById(req.params.id);
    if (!plan) {
      return res.status(404).json({
        success: false,
        message: 'Plan not found',
      });
    }

    // Update plan fields
    if (displayName !== undefined) plan.displayName = displayName;
    if (description !== undefined) plan.description = description;
    if (features !== undefined) plan.features = features;
    if (sortOrder !== undefined) plan.sortOrder = sortOrder;
    if (isActive !== undefined) plan.isActive = isActive;

    // Update Stripe if price changed
    if (price !== undefined && price !== plan.price) {
      try {
        // Update Stripe product
        if (plan.stripeProductId) {
          await stripe.products.update(plan.stripeProductId, {
            name: displayName || plan.displayName,
            description: description !== undefined ? description : plan.description,
          });

          // Deactivate old price
          if (plan.stripePriceId) {
            try {
              await stripe.prices.update(plan.stripePriceId, { active: false });
            } catch (err) {
              console.log(`Could not deactivate old price: ${err.message}`);
            }
          }

          // Create new price with updated amount
          const stripePrice = await stripe.prices.create({
            product: plan.stripeProductId,
            unit_amount: Math.round(price * 100), // Convert to cents
            currency: plan.currency.toLowerCase(),
            recurring: {
              interval: plan.billingCycle === 'monthly' ? 'month' : 'year',
            },
          });

          plan.stripePriceId = stripePrice.id;
          plan.price = price;
        }
      } catch (stripeError) {
        console.error('Error updating Stripe product:', stripeError);
        return res.status(500).json({
          success: false,
          message: 'Failed to update Stripe product',
          error: stripeError.message,
        });
      }
    } else if (displayName !== undefined || description !== undefined) {
      // Update Stripe product name/description even if price didn't change
      if (plan.stripeProductId) {
        try {
          await stripe.products.update(plan.stripeProductId, {
            name: displayName || plan.displayName,
            description: description !== undefined ? description : plan.description,
          });
        } catch (stripeError) {
          console.error('Error updating Stripe product:', stripeError);
        }
      }
    }

    await plan.save();

    res.json({
      success: true,
      message: 'Plan updated successfully',
      data: plan,
    });
  } catch (error) {
    console.error('Error updating plan:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to update plan',
      error: error.message,
    });
  }
});

// @route   DELETE /api/plans/:id
// @desc    Delete a plan
// @access  Private (Superadmin only)
router.delete('/:id', protect, async (req, res) => {
  try {
    // Check if user is superadmin
    if (req.user.role !== 'superadmin') {
      return res.status(403).json({
        success: false,
        message: 'Not authorized. Only superadmin can delete plans.',
      });
    }

    const plan = await Plan.findById(req.params.id);
    if (!plan) {
      return res.status(404).json({
        success: false,
        message: 'Plan not found',
      });
    }

    // Deactivate Stripe price (don't delete product, just deactivate price)
    if (plan.stripePriceId) {
      try {
        await stripe.prices.update(plan.stripePriceId, { active: false });
      } catch (stripeError) {
        console.error('Error deactivating Stripe price:', stripeError);
      }
    }

    // Mark plan as inactive instead of deleting
    plan.isActive = false;
    await plan.save();

    res.json({
      success: true,
      message: 'Plan deactivated successfully',
      data: plan,
    });
  } catch (error) {
    console.error('Error deleting plan:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to delete plan',
      error: error.message,
    });
  }
});

module.exports = router;

